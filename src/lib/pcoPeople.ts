import { PCO_USER_AGENT } from '@/lib/pco';

/**
 * Planning Center People: reading one person, writing their profile, and
 * creating people. Planning Center is the source of truth for members linked
 * to it, so profile edits go there first (src/lib/memberProfile.ts).
 *
 * Only a person's PRIMARY email, phone number and address are ever read or
 * written; their other entries are never touched. Writes pin API version
 * 2025-07-17 (reads elsewhere still use the app's default version).
 */

export const PCO_API_VERSION = '2025-07-17';
const API = 'https://api.planningcenteronline.com/people/v2';

export class PcoWriteError extends Error {
  constructor(
    /** Which part was refused: 'person' | 'email' | 'phone' | 'address' | 'search' | 'read'. */
    public part: string,
    public status: number,
    message: string
  ) {
    super(message);
  }
}

const headers = (token: string, write: boolean): Record<string, string> => ({
  Authorization: `Bearer ${token}`,
  'User-Agent': PCO_USER_AGENT,
  ...(write ? { 'Content-Type': 'application/json', 'X-PCO-API-Version': PCO_API_VERSION } : {}),
});

async function call(token: string, part: string, method: string, url: string, attributes?: Record<string, unknown>, type?: string) {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: headers(token, method !== 'GET'),
      ...(attributes ? { body: JSON.stringify({ data: { type, attributes } }) } : {}),
    });
  } catch {
    throw new PcoWriteError(part, 0, 'Planning Center is unavailable.');
  }
  if (!res.ok) {
    let detail = '';
    try {
      const body = await res.json();
      detail = (body?.errors ?? []).map((e: { detail?: string; title?: string }) => e.detail || e.title).filter(Boolean).join('; ');
    } catch { /* no JSON body */ }
    throw new PcoWriteError(part, res.status, detail || `Planning Center returned HTTP ${res.status}`);
  }
  if (res.status === 204) return null;
  return res.json();
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export interface PcoAddress {
  street_line_1: string;
  street_line_2: string;
  city: string;
  state: string;
  zip: string;
}

/** A person as the profile form sees them, with the ids of their primary entries. */
export interface PcoProfile {
  first_name: string;
  last_name: string;
  nickname: string;
  birthdate: string | null;
  email: { id: string; address: string } | null;
  phone: { id: string; number: string } | null;
  address: ({ id: string } & PcoAddress) | null;
}

interface Included {
  type: string;
  id: string;
  attributes: Record<string, unknown>;
}

export async function getPcoProfile(token: string, personId: string): Promise<PcoProfile> {
  const body = await call(token, 'read', 'GET', `${API}/people/${encodeURIComponent(personId)}?include=emails,phone_numbers,addresses`);
  const a = body?.data?.attributes ?? {};
  const included: Included[] = Array.isArray(body?.included) ? body.included : [];
  const primary = (type: string) => included.find((i) => i.type === type && i.attributes?.primary === true) ?? null;
  const email = primary('Email');
  const phone = primary('PhoneNumber');
  const address = primary('Address');
  return {
    first_name: str(a.first_name),
    last_name: str(a.last_name),
    nickname: str(a.nickname),
    birthdate: str(a.birthdate) || null,
    email: email ? { id: email.id, address: str(email.attributes.address) } : null,
    phone: phone ? { id: phone.id, number: str(phone.attributes.number) } : null,
    address: address
      ? {
          id: address.id,
          street_line_1: str(address.attributes.street_line_1),
          street_line_2: str(address.attributes.street_line_2),
          city: str(address.attributes.city),
          state: str(address.attributes.state),
          zip: str(address.attributes.zip),
        }
      : null,
  };
}

/** The values the profile wants in Planning Center ('' clears a primary entry). */
export interface PcoProfileUpdate {
  first_name?: string;
  last_name?: string;
  nickname?: string;
  birthdate?: string | null;
  email?: string;
  phone?: string;
  address?: PcoAddress;
}

/** What Planning Center holds afterwards, as it returned it (formatted phone, etc.). */
export interface PcoWritten {
  first_name?: string;
  last_name?: string;
  nickname?: string | null;
  birthdate?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: PcoAddress | null;
  /** The parts Planning Center accepted, in order, e.g. ['person', 'phone']. */
  accepted: string[];
}

const blankAddress = (a: PcoAddress) => !a.street_line_1 && !a.street_line_2 && !a.city && !a.state && !a.zip;

/**
 * Writes the changes to the person's profile and primary entries, in order
 * (person, email, phone, address), each only if it differs from `current`.
 * An entry is updated in place, created as primary when there is none, or
 * deleted when cleared; never any other entry. Only changed address fields
 * are sent, so an existing line 2 stays unless it was edited. Stops at the
 * first refusal (PcoWriteError, with what was accepted before it).
 */
export async function writePcoProfile(
  token: string,
  personId: string,
  current: PcoProfile,
  next: PcoProfileUpdate
): Promise<PcoWritten> {
  const out: PcoWritten = { accepted: [] };
  const pid = encodeURIComponent(personId);
  try {
    const person: Record<string, unknown> = {};
    for (const k of ['first_name', 'last_name', 'nickname'] as const) {
      if (next[k] !== undefined && next[k] !== current[k]) person[k] = next[k] || null;
    }
    if (next.birthdate !== undefined && (next.birthdate || null) !== current.birthdate) person.birthdate = next.birthdate || null;
    if (Object.keys(person).length > 0) {
      const res = await call(token, 'person', 'PATCH', `${API}/people/${pid}`, person, 'Person');
      const a = res?.data?.attributes ?? {};
      for (const k of Object.keys(person)) (out as unknown as Record<string, unknown>)[k] = k in a ? (a[k] ?? null) : person[k];
      out.accepted.push('person');
    }

    if (next.email !== undefined && next.email.toLowerCase() !== (current.email?.address ?? '').toLowerCase()) {
      out.email = await writeEntry(token, pid, 'email', 'emails', 'Email', current.email?.id ?? null,
        next.email ? { address: next.email } : null, (a) => str(a.address).toLowerCase());
      out.accepted.push('email');
    }

    if (next.phone !== undefined && next.phone !== (current.phone?.number ?? '')) {
      out.phone = await writeEntry(token, pid, 'phone', 'phone_numbers', 'PhoneNumber', current.phone?.id ?? null,
        next.phone ? { number: next.phone } : null, (a) => str(a.number));
      out.accepted.push('phone');
    }

    if (next.address) {
      const was: PcoAddress = current.address ?? { street_line_1: '', street_line_2: '', city: '', state: '', zip: '' };
      const changed: Partial<PcoAddress> = {};
      for (const k of ['street_line_1', 'street_line_2', 'city', 'state', 'zip'] as const) {
        if (next.address[k] !== was[k]) changed[k] = next.address[k];
      }
      if (Object.keys(changed).length > 0) {
        const id = current.address?.id ?? null;
        const result = await writeEntry(token, pid, 'address', 'addresses', 'Address', id,
          blankAddress(next.address) ? null : id ? changed : { ...next.address },
          (a) => ({
            street_line_1: str(a.street_line_1), street_line_2: str(a.street_line_2),
            city: str(a.city), state: str(a.state), zip: str(a.zip),
          }));
        out.address = result;
        out.accepted.push('address');
      }
    }
  } catch (e) {
    if (e instanceof PcoWriteError) (e as PcoWriteError & { written?: PcoWritten }).written = out;
    throw e;
  }
  return out;
}

/**
 * One primary entry: PATCH it (by its own id), POST a new primary one when
 * there is none, or DELETE it when cleared. Returns what PCO now holds.
 */
async function writeEntry<T>(
  token: string, pid: string, part: string, collection: string, type: string, id: string | null,
  attributes: Record<string, unknown> | null, read: (a: Record<string, unknown>) => T
): Promise<T | null> {
  if (!attributes) {
    if (id) await call(token, part, 'DELETE', `${API}/${collection}/${encodeURIComponent(id)}`);
    return null;
  }
  const res = id
    ? await call(token, part, 'PATCH', `${API}/${collection}/${encodeURIComponent(id)}`, attributes, type)
    : await call(token, part, 'POST', `${API}/people/${pid}/${collection}`, { ...attributes, location: 'Home', primary: true }, type);
  return read(res?.data?.attributes ?? attributes);
}

export interface PcoMatch {
  id: string;
  name: string;
}

/** People in Planning Center with exactly this email (any of their emails). */
export async function findPcoPeopleByEmail(token: string, email: string): Promise<PcoMatch[]> {
  const wanted = email.trim().toLowerCase();
  const body = await call(token, 'search', 'GET',
    `${API}/people?where[search_name_or_email]=${encodeURIComponent(wanted)}&include=emails&per_page=25`);
  const included: Included[] = Array.isArray(body?.included) ? body.included : [];
  const people: { id: string; attributes: Record<string, unknown>; relationships?: { emails?: { data?: { id: string }[] } } }[] =
    Array.isArray(body?.data) ? body.data : [];
  const emailById = new Map(included.filter((i) => i.type === 'Email').map((i) => [i.id, str(i.attributes.address).toLowerCase()]));
  return people
    .filter((p) => (p.relationships?.emails?.data ?? []).some((e) => emailById.get(e.id) === wanted))
    .map((p) => ({ id: String(p.id), name: `${str(p.attributes.first_name)} ${str(p.attributes.last_name)}`.trim() || str(p.attributes.name) }));
}

/**
 * Creates a person with this name and primary email. Returns their new PCO
 * id, and whether the email was saved too: once the person exists, a refused
 * email must not lose the id (retrying would create a second person with no
 * email to find them by), so it is reported, not thrown.
 */
export async function createPcoPerson(
  token: string, p: { first_name: string; last_name: string; email: string }
): Promise<{ id: string; emailSaved: boolean }> {
  const res = await call(token, 'person', 'POST', `${API}/people`, { first_name: p.first_name, last_name: p.last_name }, 'Person');
  const id = res?.data?.id;
  if (!id) throw new PcoWriteError('person', 502, 'Planning Center did not return the new person.');
  try {
    await call(token, 'email', 'POST', `${API}/people/${encodeURIComponent(String(id))}/emails`,
      { address: p.email, location: 'Home', primary: true }, 'Email');
    return { id: String(id), emailSaved: true };
  } catch (e) {
    console.error(`PCO person ${id} created, but their email was refused:`, e instanceof Error ? e.message : e);
    return { id: String(id), emailSaved: false };
  }
}
