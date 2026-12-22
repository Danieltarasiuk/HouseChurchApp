import { sql, withChurch, currentChurchId } from '@/lib/db';

/**
 * Strip apartment/unit/suite suffixes from a street address.
 * Nominatim often fails when these are included.
 * e.g. "620 NW 214th St, Apartment 5" → "620 NW 214th St"
 *      "2319 W 60th St, Apt D210" → "2319 W 60th St"
 */
function stripUnit(street: string): string {
  // Remove ", Apt ...", ", Unit ...", ", Suite ...", ", # ...", etc.
  return street.replace(/,?\s*(apt|apartment|unit|suite|ste|bldg|building|fl|floor|rm|room|#)\s*.*/i, '').trim();
}

/**
 * Build a formatted address string with street first.
 * Result: "123 Main St, Miami, FL 33165"
 */
export function buildAddress(street: string, city: string, state: string, zip: string): string {
  const stateZip = state && zip ? `${state} ${zip}` : state || zip;
  return [street, city, stateZip].filter(Boolean).join(', ');
}

/**
 * Build a geocoding-friendly address by stripping unit/apt info from street.
 */
function buildGeocodingAddress(street: string, city: string, state: string, zip: string): string {
  const cleanStreet = stripUnit(street);
  return buildAddress(cleanStreet, city, state, zip);
}

/**
 * Geocode an address string using Nominatim (free, no API key).
 * Returns { lat, lng } or null if geocoding fails.
 */
export async function geocodeAddress(address: string): Promise<{ lat: number; lng: number } | null> {
  return (await lookupAddress(address)).coords;
}

type Coords = { lat: number; lng: number };
type Lookup = { coords: Coords | null; error: boolean };

const NOMINATIM_GAP_MS = 1100;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Like geocodeAddress, but tells "the geocoder failed" (non-2xx, network,
 * bad JSON — worth a sync warning) apart from "no match for this address".
 */
async function lookupAddress(address: string): Promise<Lookup> {
  if (!address.trim()) return { coords: null, error: false };
  return nominatim(`q=${encodeURIComponent(address)}`, address);
}

async function nominatim(query: string, label: string): Promise<Lookup> {
  try {
    const url = `https://nominatim.openstreetmap.org/search?${query}&format=json&limit=1`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'GoodServant/1.0' },
    });
    if (!res.ok) {
      console.error(`Nominatim ${res.status} for: ${label}`);
      return { coords: null, error: true };
    }

    const data = await res.json();
    if (data[0]) {
      return { coords: { lat: parseFloat(data[0].lat), lng: parseFloat(data[0].lon) }, error: false };
    }
    console.log(`No geocode result for: ${label}`);
    return { coords: null, error: false };
  } catch (err) {
    console.error(`Geocoding exception for ${label}:`, err);
    return { coords: null, error: true };
  }
}

/**
 * US Census Bureau geocoder (free, no API key). It knows many US street
 * addresses that OpenStreetMap has no house numbers for.
 */
async function census(address: string): Promise<Lookup> {
  try {
    const url = `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=${encodeURIComponent(address)}&benchmark=Public_AR_Current&format=json`;
    const res = await fetch(url);
    if (!res.ok) {
      console.error(`Census geocoder ${res.status} for: ${address}`);
      return { coords: null, error: true };
    }
    const data = await res.json();
    const match = data?.result?.addressMatches?.[0]?.coordinates;
    if (match && typeof match.x === 'number' && typeof match.y === 'number') {
      return { coords: { lat: match.y, lng: match.x }, error: false };
    }
    return { coords: null, error: false };
  } catch (err) {
    console.error(`Census geocoder exception for ${address}:`, err);
    return { coords: null, error: true };
  }
}

const US_STATES = /^(a[klrsz]|c[aot]|d[ce]|fl|ga|hi|i[adln]|k[sy]|la|m[adeinost]|n[cdehjmvy]|o[hkr]|pa|ri|s[cd]|t[nx]|ut|v[at]|w[aivy]|florida)$/i;

/**
 * Geocode a member or group address, falling back step by step when the
 * full address is not found, so that everyone with an address gets a pin:
 *   1. the full address (Nominatim)
 *   2. the full address (US Census geocoder, US addresses only)
 *   3. the street without its house number, in the same city (Nominatim)
 *   4. the ZIP code (Nominatim)
 * Later steps are less precise: a pin on the right street, or in the right
 * ZIP code. Nominatim calls are spaced to respect its 1 request/second limit.
 * `error` is true only when nothing matched and some lookup failed outright.
 */
export async function geocodeParts(street: string, city: string, state: string, zip: string): Promise<Lookup> {
  const cleanStreet = stripUnit(street);
  const full = buildAddress(cleanStreet, city, state, zip);
  if (!full) return { coords: null, error: false };

  let error = false;
  let nominatimCalls = 0;
  const viaNominatim = async (query: string, label: string): Promise<Lookup> => {
    if (nominatimCalls++ > 0) await sleep(NOMINATIM_GAP_MS);
    return nominatim(query, label);
  };

  // 1. Full address.
  const first = await viaNominatim(`q=${encodeURIComponent(full)}`, full);
  if (first.coords) return first;
  // Nominatim itself is failing: further Nominatim calls would fail too.
  if (first.error) error = true;

  const zip5 = (zip.match(/\d{5}/) || [''])[0];
  const isUS = US_STATES.test(state.trim()) || (!state.trim() && !!zip5);

  // 2. Census geocoder, for US addresses with a street.
  if (isUS && cleanStreet) {
    const c = await census(full);
    if (c.coords) return c;
    if (c.error) error = true;
  }
  if (first.error) return { coords: null, error };

  // 3. The street without its house number, in the same city.
  const streetOnly = cleanStreet.replace(/^\s*\d+[a-z]?\s+/i, '').trim();
  if (streetOnly && streetOnly !== cleanStreet && city) {
    const q = `street=${encodeURIComponent(streetOnly)}&city=${encodeURIComponent(city)}` +
      (state ? `&state=${encodeURIComponent(state)}` : '') + (isUS ? '&countrycodes=us' : '');
    const s = await viaNominatim(q, `${streetOnly}, ${city}`);
    if (s.coords) return s;
    if (s.error) error = true;
  }

  // 4. The ZIP code.
  if (zip5) {
    const z = await viaNominatim(`postalcode=${zip5}${isUS ? '&countrycodes=us' : ''}`, `ZIP ${zip5}`);
    if (z.coords) return z;
    if (z.error) error = true;
  }

  return { coords: null, error };
}

export interface GeocodeBatchResult {
  geocoded: number;
  /** Lookups that failed with a geocoder error (not "no match"). */
  errors: number;
}

export interface GeocodeBatchOptions {
  /**
   * Epoch ms after which the batch stops early. Rows that were not reached
   * keep their null lat/lng and are picked up by the next run.
   */
  deadline?: number;
}

/**
 * Batch geocode members who have an address but null lat/lng.
 * Respects Nominatim's 1 request/second rate limit.
 * Called after PCO sync upsert completes.
 */
export async function geocodeMembersWithoutCoords(opts: GeocodeBatchOptions = {}): Promise<GeocodeBatchResult> {
  // Find members with address but no coords
  const rows = await sql(
    `SELECT id, address_street, address_city, address_state, address_zip
     FROM members
     WHERE is_active = true
       AND latitude IS NULL
       AND (address_street IS NOT NULL AND address_street != ''
            OR address_city IS NOT NULL AND address_city != '')
     LIMIT 500`
  );

  let geocoded = 0;
  let errors = 0;

  for (const row of rows) {
    // Only undefined means "no deadline" (0 is a deadline already passed).
    if (opts.deadline !== undefined && Date.now() >= opts.deadline) break;

    const address = buildGeocodingAddress(
      row.address_street || '',
      row.address_city || '',
      row.address_state || '',
      row.address_zip || '',
    );

    if (!address) continue;

    const { coords, error } = await geocodeParts(
      row.address_street || '',
      row.address_city || '',
      row.address_state || '',
      row.address_zip || '',
    );
    if (error) errors++;
    if (coords) {
      await sql(
        'UPDATE members SET latitude = $1, longitude = $2 WHERE id = $3',
        [coords.lat, coords.lng, row.id]
      );
      geocoded++;
    }

    // Respect Nominatim rate limit: 1 request/second
    await new Promise(r => setTimeout(r, 1100));
  }

  return { geocoded, errors };
}

/**
 * Fire-and-forget geocode for a group address.
 * Updates the groups row with lat/lng.
 */
export function geocodeGroupAsync(groupId: string, street: string, city: string, state: string, zip: string): void {
  const address = buildGeocodingAddress(street, city, state, zip);
  if (!address) return;
  // The request's transaction is over by the time the lookup returns, so the
  // update gets a transaction of its own in the same church.
  const churchId = currentChurchId();

  // Fire and forget — don't await
  geocodeAddress(address)
    .then(async (coords) => {
      if (coords) {
        await withChurch(churchId, () => sql(
          'UPDATE groups SET latitude = $1, longitude = $2 WHERE id = $3',
          [coords.lat, coords.lng, groupId]
        ), { separate: true });
      }
    })
    .catch((err) => {
      console.error('Group geocode error:', err);
    });
}

/**
 * Batch geocode groups that have address data but null lat/lng.
 * Respects Nominatim's 1 request/second rate limit.
 * Called after PCO sync campus upsert completes.
 */
export async function geocodeGroupsWithoutCoords(opts: GeocodeBatchOptions = {}): Promise<GeocodeBatchResult> {
  const rows = await sql(
    `SELECT id, address_street, address_city, address_state, address_zip
     FROM groups
     WHERE is_active = true
       AND latitude IS NULL
       AND (address_street IS NOT NULL AND address_street != ''
            OR address_city IS NOT NULL AND address_city != '')
     LIMIT 50`
  );

  let geocoded = 0;
  let errors = 0;

  for (const row of rows) {
    // Only undefined means "no deadline" (0 is a deadline already passed).
    if (opts.deadline !== undefined && Date.now() >= opts.deadline) break;

    const address = buildGeocodingAddress(
      row.address_street || '',
      row.address_city || '',
      row.address_state || '',
      row.address_zip || '',
    );

    if (!address) continue;

    const { coords, error } = await geocodeParts(
      row.address_street || '',
      row.address_city || '',
      row.address_state || '',
      row.address_zip || '',
    );
    if (error) errors++;
    if (coords) {
      await sql(
        'UPDATE groups SET latitude = $1, longitude = $2 WHERE id = $3',
        [coords.lat, coords.lng, row.id]
      );
      geocoded++;
    }

    // Respect Nominatim rate limit: 1 request/second
    await new Promise(r => setTimeout(r, 1100));
  }

  return { geocoded, errors };
}
