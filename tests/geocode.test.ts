import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { geocodeParts } from '@/lib/geocode';

type Reply = 'match' | 'none' | 'error';

/** Fake fetch: decides each geocoder's answer by which step is calling. */
function fakeGeocoders(replies: { full?: Reply; census?: Reply; street?: Reply; zip?: Reply }) {
  const calls: string[] = [];
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  const fetchFn = async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const step = url.includes('geocoding.geo.census.gov')
      ? 'census'
      : url.includes('postalcode=')
        ? 'zip'
        : url.includes('street=')
          ? 'street'
          : 'full';
    calls.push(step);
    const reply = replies[step] ?? 'none';
    if (reply === 'error') return json({ error: 'down' }, 503);
    if (step === 'census') {
      return json({ result: { addressMatches: reply === 'match' ? [{ coordinates: { x: -80.3, y: 25.8 } }] : [] } });
    }
    const coords = { full: ['25.1', '-80.1'], street: ['25.2', '-80.2'], zip: ['25.4', '-80.4'] }[step]!;
    return json(reply === 'match' ? [{ lat: coords[0], lon: coords[1] }] : []);
  };
  return { calls, fetchFn };
}

async function run<T>(p: Promise<T>): Promise<T> {
  await vi.runAllTimersAsync();
  return p;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const HIALEAH = ['8741 W 38th Ct, Apt 110', 'Hialeah', 'FL', '33018'] as const;

describe('geocodeParts fallbacks', () => {
  it('uses the full address when Nominatim finds it, with no other lookups', async () => {
    const g = fakeGeocoders({ full: 'match' });
    vi.stubGlobal('fetch', g.fetchFn);
    const r = await run(geocodeParts(...HIALEAH));
    expect(r).toEqual({ coords: { lat: 25.1, lng: -80.1 }, error: false });
    expect(g.calls).toEqual(['full']);
  });

  it('falls back to the Census geocoder', async () => {
    const g = fakeGeocoders({ census: 'match' });
    vi.stubGlobal('fetch', g.fetchFn);
    const r = await run(geocodeParts(...HIALEAH));
    expect(r).toEqual({ coords: { lat: 25.8, lng: -80.3 }, error: false });
    expect(g.calls).toEqual(['full', 'census']);
  });

  it('then to the street without its house number', async () => {
    const g = fakeGeocoders({ street: 'match' });
    vi.stubGlobal('fetch', g.fetchFn);
    const r = await run(geocodeParts(...HIALEAH));
    expect(r.coords).toEqual({ lat: 25.2, lng: -80.2 });
    expect(g.calls).toEqual(['full', 'census', 'street']);
  });

  it('then to the ZIP code', async () => {
    const g = fakeGeocoders({ zip: 'match' });
    vi.stubGlobal('fetch', g.fetchFn);
    const r = await run(geocodeParts(...HIALEAH));
    expect(r).toEqual({ coords: { lat: 25.4, lng: -80.4 }, error: false });
    expect(g.calls).toEqual(['full', 'census', 'street', 'zip']);
  });

  it('reports no match, not an error, when every lookup simply finds nothing', async () => {
    const g = fakeGeocoders({});
    vi.stubGlobal('fetch', g.fetchFn);
    expect(await run(geocodeParts(...HIALEAH))).toEqual({ coords: null, error: false });
  });

  it('stops calling Nominatim once it is failing, but still tries Census', async () => {
    const g = fakeGeocoders({ full: 'error', census: 'none' });
    vi.stubGlobal('fetch', g.fetchFn);
    expect(await run(geocodeParts(...HIALEAH))).toEqual({ coords: null, error: true });
    expect(g.calls).toEqual(['full', 'census']);
  });

  it('skips Census outside the US and the street step without a house number', async () => {
    const g = fakeGeocoders({});
    vi.stubGlobal('fetch', g.fetchFn);
    await run(geocodeParts('Calle Mayor', 'Madrid', 'Madrid', '28013'));
    expect(g.calls).toEqual(['full', 'zip']);
  });

  it('spaces Nominatim calls at least a second apart', async () => {
    const g = fakeGeocoders({});
    const times: number[] = [];
    vi.stubGlobal('fetch', (input: string) => {
      if (!input.includes('census')) times.push(Date.now());
      return g.fetchFn(input);
    });
    await run(geocodeParts(...HIALEAH));
    expect(times).toHaveLength(3);
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(1100);
    expect(times[2] - times[1]).toBeGreaterThanOrEqual(1100);
  });
});
