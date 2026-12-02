import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { NextRequest } from 'next/server';
import sharp from 'sharp';
import { current, setupTestDb, cookieJar, requestHeaders } from './helpers/db';
import { seedChurch, U, M, GROUP, CHURCH, T_ROW } from './helpers/fixtures';

vi.mock('@/lib/dbDriver', async () => (await import('./helpers/db')).testDriver);
vi.mock('next/headers', async () => (await import('./helpers/db')).headersMock);

let sessionUser: { id: string } | null = null;
vi.mock('@/lib/auth', () => ({ auth: async () => (sessionUser ? { user: sessionUser } : null) }));

const blob = vi.hoisted(() => ({
  put: vi.fn(async (pathname: string) => ({ url: `https://store1.public.blob.vercel-storage.com/${pathname}` })),
  del: vi.fn(async () => {}),
}));
vi.mock('@vercel/blob', () => blob);

/**
 * PR 1.2, against the database: the church comes from the host first.
 * A member of one church on another church's address (or on the apex, or an
 * unknown address) gets no church data from any API; sign-up and Google
 * sign-in join the address's church; Planning Center connect carries the
 * church in a signed state; branding is per church.
 */

const sql = (text: string, params?: unknown[]) => current.db!.sql(text, params);
const as = (who: keyof typeof U | null) => { sessionUser = who ? { id: U[who] } : null; };
const onHost = (host: string) => requestHeaders.set('host', host);
const req = (path: string, init?: { method?: string; body?: unknown }) =>
  new NextRequest(`http://localhost${path}`, {
    method: init?.method ?? 'GET',
    ...(init?.body !== undefined ? { body: JSON.stringify(init.body), headers: { 'content-type': 'application/json' } } : {}),
  });
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const route = (path: string) => import(`@/app/api/${path}/route`);

setupTestDb({ beforeAll, beforeEach, afterEach }, seedChurch);
beforeEach(async () => {
  as(null);
  (await import('@/lib/hostChurch')).clearHostChurchCache();
  blob.put.mockClear();
  blob.del.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** Strings only Test Church's data contains. */
const T_MARKERS = [
  CHURCH.test, GROUP.T, U.adminT, U.leaderT, U.memberT, M.adminT, M.leaderT, M.T1, M.T2, M.bothTest,
  ...Object.values(T_ROW),
  'AdminT', 'LeaderT', 'BothTest', 'Group T', 't1@example.test', 'T public prayer', 'T group prayer',
  'T meeting notes', 'T private note', 'T red flag', 'T leaders retreat', 'T sync', 'T answer', 'Portland',
];
const C_MARKERS = [CHURCH.city, GROUP.A, M.A1, 'Group A'];
const leaks = (body: unknown, markers: string[]) => {
  const text = JSON.stringify(body);
  return markers.filter((m) => text.includes(m));
};

const READS: [string, () => Promise<Response>][] = [
  ['members', async () => (await route('members')).GET()],
  ['groups', async () => (await route('groups')).GET()],
  ['dashboard', async () => (await route('dashboard')).GET()],
  ['me', async () => (await route('me')).GET()],
  ['church', async () => (await route('church')).GET()],
  ['prayer', async () => (await route('prayer')).GET()],
  ['calendar-events', async () => (await route('calendar-events')).GET(req('/api/calendar-events?from=2026-11-01&to=2026-12-31'))],
  ['calendar-events/[id] T', async () => (await route('calendar-events/[id]')).GET(req(`/api/calendar-events/${T_ROW.event}`), params(T_ROW.event))],
  ['pastoral/members', async () => (await route('pastoral/members')).GET(req('/api/pastoral/members'))],
  ['pastoral/meetings', async () => (await route('pastoral/meetings')).GET(req('/api/pastoral/meetings'))],
  ['pastoral/flags/summary', async () => (await route('pastoral/flags/summary')).GET()],
  ['pastoral/notes ?member_id=T1', async () => (await route('pastoral/notes')).GET(req(`/api/pastoral/notes?member_id=${M.T1}`))],
  ['attendance ?member_id=T1', async () => (await route('attendance')).GET(req(`/api/attendance?member_id=${M.T1}`))],
  ['attendance/history Sunday', async () => (await route('attendance/history')).GET(req('/api/attendance/history?attendance_type=sunday_service&months=4'))],
  ['attendance/sessions', async () => (await route('attendance/sessions')).GET(req('/api/attendance/sessions?attendance_type=group&months=4'))],
  ['directory-visibility church', async () => (await route('directory-visibility')).GET(req('/api/directory-visibility?scope=church'))],
  ['settings/users', async () => (await route('settings/users')).GET()],
  ['planning-center/last-sync', async () => (await route('planning-center/last-sync')).GET()],
  ['planning-center/status', async () => (await route('planning-center/status')).GET()],
  ['discipleship/answers', async () => (await route('discipleship/answers')).GET(req('/api/discipleship/answers?week=1&day=1'))],
  ['incubator/day', async () => (await route('incubator/day')).GET(req('/api/incubator/day?week=1&day=1'))],
];

const readAll = async () => {
  const out: { name: string; status: number; body: unknown }[] = [];
  for (const [name, call] of READS) {
    const res = await call();
    out.push({ name, status: res.status, body: await res.json().catch(() => null) });
  }
  return out;
};

// ---------------------------------------------------------------------------
// Membership gating per host
// ---------------------------------------------------------------------------

describe('membership gating per host', () => {
  beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 }))));

  it.each(['admin', 'pastorA', 'memberA1'] as const)(
    'a CityChurch %s on test-church.<host> gets no Test Church data from any API',
    async (who) => {
      for (const host of ['test-church.localhost:3000', 'test-church.goodservant.app']) {
        onHost(host);
        as(who);
        for (const r of await readAll()) {
          expect(leaks(r.body, T_MARKERS), `${who} ${host} ${r.name}`).toEqual([]);
          expect(leaks(r.body, C_MARKERS), `${who} ${host} ${r.name} (own church)`).toEqual([]);
          expect(r.status, `${who} ${host} ${r.name}`).toBe(403);
          expect((r.body as { reason?: string }).reason).toBe('no_access');
        }
      }
    }
  );

  it("ignores the switcher cookie where the host names the church", async () => {
    onHost('test-church.localhost:3000');
    cookieJar.set('kinly-church', CHURCH.city);
    as('admin');
    const res = await (await route('members')).GET();
    expect(res.status).toBe(403);
  });

  it('a member of both churches sees only the church of the address', async () => {
    as('both');
    onHost('test-church.goodservant.app');
    const t = await (await (await route('me')).GET()).json();
    expect(JSON.stringify(t)).not.toContain(M.bothCity);
    onHost('citychurch.goodservant.app');
    for (const r of await readAll()) expect(leaks(r.body, T_MARKERS), r.name).toEqual([]);
  });

  it("Test Church's own admin sees Test Church on its address", async () => {
    onHost('test-church.localhost:3000');
    as('adminT');
    const res = await (await route('church')).GET();
    expect(res.status).toBe(200);
    expect((await res.json()).church.id).toBe(CHURCH.test);
  });

  it('a platform admin opens any church by its address', async () => {
    as('platform');
    onHost('test-church.goodservant.app');
    expect((await (await (await route('church')).GET()).json()).church.id).toBe(CHURCH.test);
    onHost('citychurch.goodservant.app');
    expect((await (await (await route('church')).GET()).json()).church.id).toBe(CHURCH.city);
  });

  it.each([
    ['the apex', 'goodservant.app', 404, 'no_church_host'],
    ['the local apex', 'localhost:3000', 404, 'no_church_host'],
    ['an unknown church', 'nochurch.goodservant.app', 404, 'church_not_found'],
    ['a reserved slug', 'admin.goodservant.app', 404, 'church_not_found'],
    ['a nested subdomain', 'a.citychurch.goodservant.app', 404, 'church_not_found'],
  ])('%s has no church data for anyone', async (_label, host, status, reason) => {
    onHost(host);
    for (const who of ['admin', 'both', 'platform'] as const) {
      as(who);
      for (const r of await readAll()) {
        expect([r.name, r.status, (r.body as { reason?: string }).reason]).toEqual([r.name, status, reason]);
        expect(leaks(r.body, [...T_MARKERS, ...C_MARKERS]), r.name).toEqual([]);
      }
    }
  });

  it('previews and 127.0.0.1 keep the older rules (cookie, then first membership)', async () => {
    as('both');
    onHost('house-church-app-git-x.vercel.app');
    cookieJar.set('kinly-church', CHURCH.test);
    expect((await (await (await route('church/current')).POST(new Request('http://x/', { method: 'POST', body: JSON.stringify({ churchId: CHURCH.test }) }))).json()).churchId).toBe(CHURCH.test);
    const { resolveChurchForUser } = await import('@/lib/currentChurch');
    expect((await resolveChurchForUser(U.both))?.churchId).toBe(CHURCH.test);
    onHost('127.0.0.1:3000');
    cookieJar.delete('kinly-church');
    expect((await resolveChurchForUser(U.memberA1))?.churchId).toBe(CHURCH.city);
  });
});

// ---------------------------------------------------------------------------
// Signing up and signing in to the address's church
// ---------------------------------------------------------------------------

describe('sign-up and sign-in by address', () => {
  const register = async (email: string) => {
    const { POST } = await import('@/app/api/auth/register/route');
    return POST(new Request('http://localhost/api/auth/register', {
      method: 'POST', body: JSON.stringify({ name: 'New Person', email, password: 'longenough' }),
    }));
  };

  it('registering on a church address asks to join that church (pending)', async () => {
    onHost('test-church.goodservant.app');
    expect((await register('new@example.test')).status).toBe(200);
    const rows = await sql(`SELECT m.church_id, m.status FROM church_memberships m JOIN users u ON u.id = m.user_id WHERE u.email = 'new@example.test'`);
    expect(rows).toEqual([{ church_id: CHURCH.test, status: 'pending' }]);
  });

  it('registering on the apex or an unknown address is refused', async () => {
    for (const host of ['goodservant.app', 'nochurch.goodservant.app']) {
      onHost(host);
      const res = await register(`x-${host}@example.test`);
      expect(res.status, host).toBe(400);
      expect((await res.json()).reason).toBe('no_church');
    }
    expect(await sql(`SELECT id FROM users WHERE email LIKE 'x-%'`)).toEqual([]);
  });

  it('Google sign-in on the apex asks to join the church it returns to (from the checked callback URL)', async () => {
    onHost('goodservant.app');
    cookieJar.set('__Secure-authjs.callback-url', 'https://test-church.goodservant.app/dashboard');
    const { googleSignIn } = await import('@/lib/memberLink');
    const { id } = await googleSignIn('g1@example.test', 'Gee One');
    expect(await sql('SELECT church_id, status FROM church_memberships WHERE user_id = $1', [id]))
      .toEqual([{ church_id: CHURCH.test, status: 'pending' }]);
  });

  it('with central sign-in, the church comes from the shared callback cookie; a stale default-named one is ignored', async () => {
    vi.stubEnv('NEXTAUTH_URL', 'https://goodservant.app');
    onHost('goodservant.app');
    cookieJar.set('__Secure-authjs.callback-url', 'https://citychurch.goodservant.app/dashboard'); // stale, host-only
    cookieJar.set('__Secure-gs.callback-url', 'https://test-church.goodservant.app/dashboard');
    const { googleSignIn } = await import('@/lib/memberLink');
    const { id } = await googleSignIn('central@example.test', 'Central');
    expect(await sql('SELECT church_id FROM church_memberships WHERE user_id = $1', [id])).toEqual([{ church_id: CHURCH.test }]);

    cookieJar.delete('__Secure-gs.callback-url');
    const { id: other } = await googleSignIn('central2@example.test', 'Central Two');
    expect(await sql('SELECT church_id FROM church_memberships WHERE user_id = $1', [other])).toEqual([]);
  });

  it('Google sign-in on the apex with no church to return to creates the account only', async () => {
    onHost('goodservant.app');
    const { googleSignIn } = await import('@/lib/memberLink');
    for (const cb of [null, 'https://goodservant.app/', 'https://evil.com/x', 'https://nochurch.goodservant.app/']) {
      cookieJar.clear();
      if (cb) cookieJar.set('__Secure-authjs.callback-url', cb);
      const email = `g-${Math.random().toString(36).slice(2)}@example.test`;
      const { id } = await googleSignIn(email, 'Gee');
      expect(await sql('SELECT church_id FROM church_memberships WHERE user_id = $1', [id]), String(cb)).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------
// Google sign-in on a church's address: linked and active only when the
// church already has this email; otherwise pending, like an email sign-up
// ---------------------------------------------------------------------------

describe('Google sign-in joins a church only through its own member records', () => {
  beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 }))));

  const google = async (host: string, email: string, name = 'Google Person') => {
    onHost(host);
    const { googleSignIn } = await import('@/lib/memberLink');
    return (await googleSignIn(email, name)).id;
  };
  const membership = async (userId: string, churchId: string) =>
    (await sql('SELECT role, status FROM church_memberships WHERE user_id = $1 AND church_id = $2', [userId, churchId]))[0] ?? null;

  it("a stranger's sign-in is pending, creates no member, and gets no data from any API", async () => {
    const id = await google('test-church.goodservant.app', 'stranger@gmail.example', 'Stranger');
    expect(await membership(id, CHURCH.test)).toEqual({ role: 'member', status: 'pending' });
    expect(await membership(id, CHURCH.city)).toBeNull();
    expect(await sql('SELECT id FROM members WHERE user_id = $1', [id])).toEqual([]);

    sessionUser = { id };
    for (const r of await readAll()) {
      expect([r.name, r.status], r.name).toEqual([r.name, 403]);
      // Admin-only routes refuse on the role first; the rest because it is pending.
      expect(['account_pending', undefined], r.name).toContain((r.body as { reason?: string }).reason);
      expect(leaks(r.body, T_MARKERS), r.name).toEqual([]);
    }
    // The page shows the waiting screen.
    const { pageChurch } = await import('@/lib/pageChurch');
    expect((await pageChurch()).mode).toBe('pending');
  });

  it("an email the church already has (synced from Planning Center) is linked and active", async () => {
    await sql(`UPDATE members SET email = 'Pco.Person@Example.test', pco_id = 'pco-777' WHERE id = $1`, [M.T2]);
    const id = await google('test-church.goodservant.app', 'pco.person@example.test');
    expect(await membership(id, CHURCH.test)).toEqual({ role: 'member', status: 'active' });
    expect((await sql('SELECT user_id FROM members WHERE id = $1', [M.T2]))[0].user_id).toBe(id);

    sessionUser = { id };
    const res = await (await route('me')).GET();
    expect(res.status).toBe(200);
  });

  it('a shared email (several matching members) is not auto-linked: pending, for an admin to pick', async () => {
    // A family sharing one address: T2, and a spouse also unlinked and active.
    await sql(`UPDATE members SET email = 'Family@Example.test' WHERE id = $1`, [M.T2]);
    const [{ id: spouse }] = await sql(
      `INSERT INTO members (church_id, first_name, last_name, email, is_active)
       VALUES ($1, 'Spouse', 'Family', 'family@example.test', true) RETURNING id`,
      [CHURCH.test]
    );
    const id = await google('test-church.goodservant.app', 'family@example.test');
    expect(await membership(id, CHURCH.test)).toEqual({ role: 'member', status: 'pending' });
    expect(await sql('SELECT user_id FROM members WHERE id = ANY($1::uuid[])', [[M.T2, spouse]]))
      .toEqual([{ user_id: null }, { user_id: null }]);

    // The same family with only one unlinked member left: a new account links to it.
    await sql(`UPDATE members SET is_active = false WHERE id = $1`, [spouse]);
    const other = await google('test-church.goodservant.app', 'FAMILY@example.test'.toLowerCase().replace('family', 'family'));
    expect(other).toBe(id); // same email, same account: its pending membership stays pending
    expect(await membership(id, CHURCH.test)).toMatchObject({ status: 'pending' });
  });

  it('does not link a member that is inactive or already linked to someone else', async () => {
    await sql(`UPDATE members SET email = 'gone@example.test', is_active = false WHERE id = $1`, [M.T2]);
    const gone = await google('test-church.goodservant.app', 'gone@example.test');
    expect(await membership(gone, CHURCH.test)).toMatchObject({ status: 'pending' });
    expect((await sql('SELECT user_id FROM members WHERE id = $1', [M.T2]))[0].user_id).toBeNull();

    const [{ email: takenEmail }] = await sql('SELECT email FROM members WHERE id = $1', [M.leaderT]);
    const taken = await google('test-church.goodservant.app', String(takenEmail).toUpperCase());
    expect(taken).not.toBe(U.leaderT);
    expect(await membership(taken, CHURCH.test)).toMatchObject({ status: 'pending' });
    expect((await sql('SELECT user_id FROM members WHERE id = $1', [M.leaderT]))[0].user_id).toBe(U.leaderT);
  });

  it("a member of CityChurch signing in on Test Church's address is pending there, still active at home", async () => {
    // Sign-ins store emails lowercased; the fixtures' are mixed case.
    await sql('UPDATE users SET email = LOWER(email) WHERE id = $1', [U.memberA1]);
    const [{ email }] = await sql('SELECT email FROM users WHERE id = $1', [U.memberA1]);
    const id = await google('test-church.goodservant.app', String(email));
    expect(id).toBe(U.memberA1);
    expect(await membership(U.memberA1, CHURCH.test)).toEqual({ role: 'member', status: 'pending' });
    expect(await membership(U.memberA1, CHURCH.city)).toMatchObject({ status: 'active' });

    as('memberA1');
    for (const r of await readAll()) {
      expect([r.name, r.status], r.name).toEqual([r.name, 403]);
      expect(leaks(r.body, T_MARKERS), r.name).toEqual([]);
    }
    const { pageChurch } = await import('@/lib/pageChurch');
    expect((await pageChurch()).mode).toBe('pending');
    onHost('citychurch.goodservant.app');
    expect((await (await route('me')).GET()).status).toBe(200);
  });

  it('an existing active membership is unaffected', async () => {
    await sql('UPDATE users SET email = LOWER(email) WHERE id = $1', [U.both]);
    const [{ email }] = await sql('SELECT email FROM users WHERE id = $1', [U.both]);
    const before = await sql('SELECT church_id, role, status FROM church_memberships WHERE user_id = $1 ORDER BY church_id', [U.both]);
    const linkedBefore = await sql('SELECT id FROM members WHERE user_id = $1 ORDER BY id', [U.both]);
    for (const host of ['test-church.goodservant.app', 'citychurch.goodservant.app']) {
      expect(await google(host, String(email))).toBe(U.both);
    }
    expect(await sql('SELECT church_id, role, status FROM church_memberships WHERE user_id = $1 ORDER BY church_id', [U.both])).toEqual(before);
    expect(await sql('SELECT id FROM members WHERE user_id = $1 ORDER BY id', [U.both])).toEqual(linkedBefore);
  });

  it('a pending membership stays pending on a later sign-in, even if a matching member appears', async () => {
    const id = await google('test-church.goodservant.app', 'later@example.test');
    await sql(`UPDATE members SET email = 'later@example.test' WHERE id = $1`, [M.T2]);
    await google('test-church.goodservant.app', 'later@example.test');
    expect(await membership(id, CHURCH.test)).toMatchObject({ status: 'pending' });
    expect((await sql('SELECT user_id FROM members WHERE id = $1', [M.T2]))[0].user_id).toBeNull();
  });

  it('an admin approves it like any pending account', async () => {
    const id = await google('test-church.goodservant.app', 'approve-me@example.test');
    onHost('test-church.goodservant.app');
    as('adminT');
    const { POST } = await import('@/app/api/settings/users/approve/route');
    const res = await POST(new Request('http://x/api/settings/users/approve', { method: 'POST', body: JSON.stringify({ userId: id, create: true }) }));
    expect(res.status).toBe(200);
    expect(await membership(id, CHURCH.test)).toMatchObject({ status: 'active' });
  });
});

// ---------------------------------------------------------------------------
// Planning Center connect: one callback on the apex, church in the signed state
// ---------------------------------------------------------------------------

describe('Planning Center connect across hosts', () => {
  beforeEach(() => {
    vi.stubEnv('PCO_APP_ID', 'app-id');
    vi.stubEnv('PCO_SECRET', 'secret');
    vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
    vi.stubEnv('NEXTAUTH_URL', 'https://goodservant.app');
  });

  const authorize = async (host: string) => {
    onHost(host);
    const { GET } = await import('@/app/api/planning-center/authorize/route');
    return GET(new Request(`https://${host}/api/planning-center/authorize`));
  };
  const callback = async (state: string | null, nonceCookie: string | null) => {
    requestHeaders.clear();
    onHost('goodservant.app');
    cookieJar.clear();
    if (nonceCookie) cookieJar.set('pco_oauth_state', nonceCookie);
    const { GET } = await import('@/app/api/planning-center/callback/route');
    const q = new URLSearchParams({ code: 'the-code', ...(state ? { state } : {}) });
    return GET(new Request(`https://goodservant.app/api/planning-center/callback?${q}`));
  };
  const tokenFetch = () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ access_token: 'at', refresh_token: 'rt' }), { status: 200 }));
    vi.stubGlobal('fetch', f);
    return f;
  };
  const start = async (host: string) => {
    const res = await authorize(host);
    const loc = new URL(res.headers.get('location')!);
    const cookie = res.cookies.get('pco_oauth_state')!;
    return { loc, state: loc.searchParams.get('state')!, cookie };
  };

  it('sends PCO the one apex callback, and scopes the nonce cookie to .goodservant.app', async () => {
    as('adminT');
    const { loc, state, cookie } = await start('test-church.goodservant.app');
    expect(loc.searchParams.get('redirect_uri')).toBe('https://goodservant.app/api/planning-center/callback');
    expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: 'lax', path: '/api/planning-center/callback', domain: '.goodservant.app', maxAge: 600 });
    const { verifyPcoState } = await import('@/lib/pcoOAuthState');
    expect(verifyPcoState(state)).toMatchObject({ n: cookie.value, c: CHURCH.test, u: U.adminT, r: 'https://test-church.goodservant.app' });
  });

  it('stores the token for the church in the state and returns to its Settings', async () => {
    as('adminT');
    const { state, cookie } = await start('test-church.goodservant.app');
    const fetchMock = tokenFetch();
    const res = await callback(state, cookie.value);
    const to = new URL(res.headers.get('location')!);
    expect(to.origin + to.pathname).toBe('https://test-church.goodservant.app/settings');
    expect(to.searchParams.get('pco_connected')).toBe('true');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body).redirect_uri)
      .toBe('https://goodservant.app/api/planning-center/callback');
    expect(await sql('SELECT church_id, user_id FROM pco_tokens')).toEqual([{ church_id: CHURCH.test, user_id: U.adminT }]);
    expect(cookieJar.has('pco_oauth_state')).toBe(false);
  });

  it('rejects a forged, tampered, expired or replayed state, or no cookie, without exchanging the code', async () => {
    as('adminT');
    const { state, cookie } = await start('test-church.goodservant.app');
    const { signPcoState } = await import('@/lib/pcoOAuthState');
    const [body, mac] = state.split('.');
    const tampered = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), c: CHURCH.city })).toString('base64url');
    const expired = signPcoState({ n: cookie.value, c: CHURCH.test, u: U.adminT, r: 'https://test-church.goodservant.app' }, Date.now() - 11 * 60 * 1000);
    const cases: [string, string | null, string | null][] = [
      ['missing state', null, cookie.value],
      ['forged state', 'forged.state', cookie.value],
      ['tampered church', `${tampered}.${mac}`, cookie.value],
      ['expired', expired, cookie.value],
      ['no cookie', state, null],
      ['other nonce', state, 'another-browsers-nonce'],
    ];
    for (const [label, s, c] of cases) {
      const fetchMock = tokenFetch();
      const res = await callback(s, c);
      expect(new URL(res.headers.get('location')!).searchParams.get('pco_error'), label).toBe('state_mismatch');
      expect(fetchMock, label).not.toHaveBeenCalled();
    }
    expect(await sql('SELECT * FROM pco_tokens')).toEqual([]);
  });

  it('refuses when someone else is signed in at the callback, or the user is not an admin of that church', async () => {
    as('adminT');
    const { state, cookie } = await start('test-church.goodservant.app');
    as('admin'); // CityChurch's admin, not Test Church's
    let fetchMock = tokenFetch();
    expect(new URL((await callback(state, cookie.value)).headers.get('location')!).searchParams.get('pco_error')).toBe('state_mismatch');
    expect(fetchMock).not.toHaveBeenCalled();

    // Demoted between authorize and callback.
    as('adminT');
    const second = await start('test-church.goodservant.app');
    await sql(`UPDATE church_memberships SET role = 'member' WHERE user_id = $1 AND church_id = $2`, [U.adminT, CHURCH.test]);
    fetchMock = tokenFetch();
    expect(new URL((await callback(second.state, second.cookie.value)).headers.get('location')!).searchParams.get('pco_error')).toBe('forbidden');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await sql('SELECT * FROM pco_tokens')).toEqual([]);
  });

  it('never returns to a host outside the allowlist, even with a validly signed state', async () => {
    as('adminT');
    const { signPcoState } = await import('@/lib/pcoOAuthState');
    const state = signPcoState({ n: 'nonce', c: CHURCH.test, u: U.adminT, r: 'https://evil.com' });
    tokenFetch();
    const to = new URL((await callback(state, 'nonce')).headers.get('location')!);
    expect(to.origin).toBe('https://goodservant.app');
  });

  it('a CityChurch admin cannot start a connect for Test Church', async () => {
    as('admin');
    const res = await authorize('test-church.goodservant.app');
    expect(res.status).toBe(403);
  });

  it('without central sign-in (localhost) the callback stays on the same host, host-only cookie', async () => {
    vi.stubEnv('NEXTAUTH_URL', 'http://localhost:3000');
    as('adminT');
    onHost('test-church.localhost:3000');
    const { GET } = await import('@/app/api/planning-center/authorize/route');
    const res = await GET(new Request('http://test-church.localhost:3000/api/planning-center/authorize'));
    expect(new URL(res.headers.get('location')!).searchParams.get('redirect_uri')).toBe('http://test-church.localhost:3000/api/planning-center/callback');
    expect(res.cookies.get('pco_oauth_state')!.domain).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Branding per church
// ---------------------------------------------------------------------------

describe('branding', () => {
  const putColors = async (body: unknown) => (await route('church/branding')).PUT(new Request('http://x/api/church/branding', { method: 'PUT', body: JSON.stringify(body) }));
  const uploadLogo = async (bytes: Uint8Array, name = 'logo.png') => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(bytes)]), name);
    return (await route('church/logo')).POST(new Request('http://x/api/church/logo', { method: 'POST', body: form }));
  };
  const png = () => sharp({ create: { width: 32, height: 32, channels: 4, background: '#123456' } }).png().toBuffer();
  const churchRow = async (id: string) => (await sql('SELECT logo_url, primary_color, accent_color FROM churches WHERE id = $1', [id]))[0];

  it('admins save colors for their own church only; Test Church can differ', async () => {
    onHost('citychurch.localhost:3000');
    as('admin');
    const res = await putColors({ primary_color: '#FFFFFF', accent_color: 'ff0' });
    expect(res.status).toBe(200);
    expect((await res.json()).warnings).toEqual(expect.arrayContaining(['accentText']));
    onHost('test-church.localhost:3000');
    as('adminT');
    expect((await putColors({ primary_color: '#000000', accent_color: '#ff8800' })).status).toBe(200);
    expect(await churchRow(CHURCH.city)).toMatchObject({ primary_color: '#ffffff', accent_color: '#ffff00' });
    expect(await churchRow(CHURCH.test)).toMatchObject({ primary_color: '#000000', accent_color: '#ff8800' });

    // Back to the default.
    onHost('citychurch.localhost:3000');
    as('admin');
    expect((await putColors({ primary_color: null, accent_color: '' })).status).toBe(200);
    expect(await churchRow(CHURCH.city)).toMatchObject({ primary_color: null, accent_color: null });
  });

  it('rejects invalid colors, non-admins, and admins of another church', async () => {
    onHost('citychurch.localhost:3000');
    as('admin');
    const bad = await putColors({ primary_color: 'red; background:url(x)', accent_color: '#12' });
    expect(bad.status).toBe(400);
    expect((await bad.json()).fields).toEqual([
      { field: 'primary_color', reason: 'invalid_color' }, { field: 'accent_color', reason: 'invalid_color' },
    ]);
    as('pastorA');
    expect((await putColors({ primary_color: '#000000' })).status).toBe(403);
    onHost('test-church.localhost:3000');
    as('admin');
    expect((await putColors({ primary_color: '#000000' })).status).toBe(403);
    expect(await churchRow(CHURCH.test)).toMatchObject({ primary_color: null });
  });

  it('uploads a logo to Blob as PNG, replaces and removes it, deleting the old file', async () => {
    vi.stubEnv('BLOB_READ_WRITE_TOKEN', 'test-token');
    onHost('test-church.localhost:3000');
    as('adminT');
    const first = await uploadLogo(await png());
    expect(first.status).toBe(200);
    const url1 = (await first.json()).logo_url as string;
    expect(url1).toMatch(new RegExp(`^https://store1\\.public\\.blob\\.vercel-storage\\.com/churches/${CHURCH.test}/logo-[0-9a-f]{16}\\.png$`));
    expect(blob.put).toHaveBeenCalledWith(expect.any(String), expect.any(Buffer), expect.objectContaining({ access: 'public', contentType: 'image/png' }));
    expect((await churchRow(CHURCH.test)).logo_url).toBe(url1);
    expect((await churchRow(CHURCH.city)).logo_url).toBeNull();

    const second = await uploadLogo(await png());
    const url2 = (await second.json()).logo_url;
    expect(url2).not.toBe(url1);
    expect(blob.del).toHaveBeenCalledWith(url1);

    const removed = await (await route('church/logo')).DELETE();
    expect(removed.status).toBe(200);
    expect((await churchRow(CHURCH.test)).logo_url).toBeNull();
    expect(blob.del).toHaveBeenCalledWith(url2);
  });

  it('validates uploads on the server', async () => {
    vi.stubEnv('BLOB_READ_WRITE_TOKEN', 'test-token');
    onHost('citychurch.localhost:3000');
    as('admin');
    const reason = async (res: Response) => [res.status, (await res.json()).reason];
    expect(await reason(await uploadLogo(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'x.svg'))).toEqual([400, 'unsafe_svg']);
    expect(await reason(await uploadLogo(new TextEncoder().encode('MZ executable'), 'logo.png'))).toEqual([400, 'unsupported_type']);
    const big = new Uint8Array(2 * 1024 * 1024 + 1);
    big.set(await png());
    expect(await reason(await uploadLogo(big))).toEqual([400, 'too_large']);
    expect(blob.put).not.toHaveBeenCalled();
    as('memberA1');
    expect((await uploadLogo(await png())).status).toBe(403);
  });

  it('says so when no Blob store is connected', async () => {
    vi.stubEnv('BLOB_READ_WRITE_TOKEN', '');
    onHost('citychurch.localhost:3000');
    as('admin');
    const res = await uploadLogo(await png());
    expect(res.status).toBe(503);
    expect((await res.json()).reason).toBe('not_configured');
  });
});

// ---------------------------------------------------------------------------
// Manifest per host
// ---------------------------------------------------------------------------

describe('manifest per host', () => {
  const manifest = async (host: string) => {
    onHost(host);
    const { GET } = await import('@/app/manifest.webmanifest/route');
    const res = await GET();
    expect(res.headers.get('content-type')).toBe('application/manifest+json');
    return res.json();
  };

  it("each church's address gets its own name and color; the apex and unknown addresses get Good Servant's", async () => {
    await sql(`UPDATE churches SET primary_color = '#334455' WHERE id = $1`, [CHURCH.test]);
    expect(await manifest('citychurch.goodservant.app')).toMatchObject({ name: 'CityChurch', start_url: '/dashboard', theme_color: '#0b1d3a' });
    expect(await manifest('test-church.localhost:3000')).toMatchObject({ name: 'Test Church', short_name: 'Test Church', theme_color: '#334455' });
    expect(await manifest('goodservant.app')).toMatchObject({ name: 'Good Servant', start_url: '/' });
    expect(await manifest('nochurch.goodservant.app')).toMatchObject({ name: 'Good Servant' });
  });

  it('serves icons for the host, and 404 for other names', async () => {
    onHost('test-church.localhost:3000');
    const { GET } = await import('@/app/icons/[file]/route');
    const ok = await GET(new Request('http://x/icons/icon-512.png'), { params: Promise.resolve({ file: 'icon-512.png' }) });
    expect(ok.headers.get('content-type')).toBe('image/png');
    expect((await sharp(Buffer.from(await ok.arrayBuffer())).metadata()).width).toBe(512);
    const missing = await GET(new Request('http://x/icons/../../etc'), { params: Promise.resolve({ file: '..%2F..%2Fetc' }) });
    expect(missing.status).toBe(404);
  });
});
