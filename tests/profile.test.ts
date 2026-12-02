import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { current, setupTestDb, requestHeaders } from './helpers/db';
import { seedChurch, U, M, CHURCH } from './helpers/fixtures';
import { newFakePco, fakeFetch } from './helpers/fakePco';
import { translations } from '@/lib/translations';

vi.mock('@/lib/dbDriver', async () => (await import('./helpers/db')).testDriver);
vi.mock('next/headers', async () => (await import('./helpers/db')).headersMock);

let sessionUser: { id: string } | null = null;
vi.mock('@/lib/auth', () => ({ auth: async () => (sessionUser ? { user: sessionUser } : null) }));

/**
 * Editable My profile and approve-and-create, with Planning Center as the
 * source of truth for linked members: PCO first (only primary entries), then
 * our row, then the audit log; app-only otherwise; the sign-in email never
 * changes; only the member, admins and their group's pastor may edit; only a
 * current admin's connection is ever used.
 */

const sql = (text: string, params?: unknown[]) => current.db!.sql(text, params);
const as = (id: string | null) => { sessionUser = id ? { id } : null; };
const CITY = 'citychurch.goodservant.app';

// ---------------------------------------------------------------------------
// A fake Planning Center People API (one person store, writes and reads)
// ---------------------------------------------------------------------------

interface Entry { id: string; primary: boolean; [k: string]: unknown }
interface FakePerson {
  id: string; first_name: string; last_name: string; nickname: string | null; birthdate: string | null;
  emails: Entry[]; phones: Entry[]; addresses: Entry[];
}
interface Call { method: string; url: string; headers: Record<string, string>; body: unknown }

class FakePeople {
  people = new Map<string, FakePerson>();
  calls: Call[] = [];
  /** method + path regex -> HTTP status to refuse with */
  refuse: { method: string; path: RegExp; status: number }[] = [];
  private seq = 100;

  add(p: Partial<FakePerson> & { id: string }) {
    this.people.set(p.id, { first_name: '', last_name: '', nickname: null, birthdate: null, emails: [], phones: [], addresses: [], ...p });
  }
  get writes() { return this.calls.filter((c) => c.method !== 'GET'); }

  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    this.calls.push({ method, url, headers, body });
    const path = new URL(url).pathname.replace('/people/v2', '');
    for (const r of this.refuse) {
      if (r.method === method && r.path.test(path)) return json({ errors: [{ detail: 'Not allowed' }] }, r.status);
    }
    const attrs = (body as { data?: { attributes?: Record<string, unknown> } })?.data?.attributes ?? {};
    let m: RegExpMatchArray | null;

    if (method === 'GET' && (m = path.match(/^\/people\/([^/]+)$/))) {
      const p = this.people.get(m[1]);
      if (!p) return json({ errors: [{ detail: 'Not found' }] }, 404);
      return json({ data: this.personData(p), included: this.included(p) });
    }
    if (method === 'GET' && path === '/people') {
      const q = (new URL(url).searchParams.get('where[search_name_or_email]') ?? '').toLowerCase();
      const found = [...this.people.values()].filter((p) => p.emails.some((e) => String(e.address).toLowerCase() === q));
      return json({ data: found.map((p) => this.personData(p)), included: found.flatMap((p) => this.included(p)) });
    }
    if (method === 'POST' && path === '/people') {
      const id = `new-${++this.seq}`;
      this.add({ id, first_name: String(attrs.first_name ?? ''), last_name: String(attrs.last_name ?? '') });
      return json({ data: this.personData(this.people.get(id)!) }, 201);
    }
    if (method === 'PATCH' && (m = path.match(/^\/people\/([^/]+)$/))) {
      const p = this.people.get(m[1])!;
      Object.assign(p, attrs);
      return json({ data: this.personData(p) });
    }
    if ((m = path.match(/^\/people\/([^/]+)\/(emails|phone_numbers|addresses)$/)) && method === 'POST') {
      const p = this.people.get(m[1])!;
      const e: Entry = { id: `x${++this.seq}`, primary: false, ...this.clean(m[2], attrs) };
      this.list(p, m[2]).push(e);
      return json({ data: { id: e.id, attributes: e } }, 201);
    }
    if ((m = path.match(/^\/(emails|phone_numbers|addresses)\/([^/]+)$/))) {
      for (const p of this.people.values()) {
        const list = this.list(p, m[1]);
        const i = list.findIndex((e) => e.id === m![2]);
        if (i < 0) continue;
        if (method === 'DELETE') { list.splice(i, 1); return new Response(null, { status: 204 }); }
        Object.assign(list[i], this.clean(m[1], attrs));
        return json({ data: { id: list[i].id, attributes: list[i] } });
      }
      return json({ errors: [{ detail: 'Not found' }] }, 404);
    }
    return json({ errors: [{ detail: `unexpected ${method} ${path}` }] }, 500);
  };

  /** PCO formats phone numbers and keeps email case; we model the formatting. */
  private clean(kind: string, a: Record<string, unknown>) {
    if (kind === 'phone_numbers' && typeof a.number === 'string') {
      const d = a.number.replace(/\D/g, '');
      return { ...a, number: d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : a.number };
    }
    return a;
  }
  private list(p: FakePerson, kind: string) {
    return kind === 'emails' ? p.emails : kind === 'phone_numbers' ? p.phones : p.addresses;
  }
  private personData(p: FakePerson) {
    return {
      id: p.id, type: 'Person',
      attributes: { first_name: p.first_name, last_name: p.last_name, nickname: p.nickname, birthdate: p.birthdate, name: `${p.first_name} ${p.last_name}` },
      relationships: { emails: { data: p.emails.map((e) => ({ id: e.id, type: 'Email' })) } },
    };
  }
  private included(p: FakePerson) {
    return [
      ...p.emails.map((e) => ({ id: e.id, type: 'Email', attributes: e })),
      ...p.phones.map((e) => ({ id: e.id, type: 'PhoneNumber', attributes: e })),
      ...p.addresses.map((e) => ({ id: e.id, type: 'Address', attributes: e })),
    ];
  }
}
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

// ---------------------------------------------------------------------------

let pco: FakePeople;

setupTestDb({ beforeAll, beforeEach, afterEach }, seedChurch);
beforeEach(async () => {
  as(null);
  requestHeaders.set('host', CITY);
  (await import('@/lib/hostChurch')).clearHostChurchCache();
  pco = new FakePeople();
  vi.stubGlobal('fetch', vi.fn(pco.fetch));
  vi.stubEnv('PCO_APP_ID', 'app-id');
  vi.stubEnv('PCO_SECRET', 'secret');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

/** CityChurch's admin has connected Planning Center. */
async function connect(userId: string = U.admin) {
  await sql(
    `INSERT INTO pco_tokens (church_id, user_id, access_token, refresh_token, expires_at)
     VALUES ($1, $2, 'tok', 'ref', NOW() + interval '1 hour')`,
    [CHURCH.city, userId]
  );
}

/** memberA1 linked to PCO person p1, who has two phones (one primary) and an address with line 2. */
async function linkedA1() {
  await sql(`UPDATE members SET pco_id = 'p1', email = 'a1@old.example', phone = '3055550000',
             address_street = '1 Old St, Apt 9', address_city = 'Miami', address_state = 'FL', address_zip = '33101' WHERE id = $1`, [M.A1]);
  pco.add({
    id: 'p1', first_name: 'Anna', last_name: 'One', nickname: null, birthdate: '1990-03-04',
    emails: [{ id: 'e1', primary: true, address: 'a1@old.example', location: 'Home' }],
    phones: [
      { id: 'ph1', primary: true, number: '(305) 555-0000', location: 'Mobile' },
      { id: 'ph2', primary: false, number: '(305) 555-9999', location: 'Work' },
    ],
    addresses: [{ id: 'ad1', primary: true, street_line_1: '1 Old St', street_line_2: 'Apt 9', city: 'Miami', state: 'FL', zip: '33101' }],
  });
}

const profileGet = async () => (await import('@/app/api/profile/route')).GET();
const profilePut = async (body: unknown) =>
  (await import('@/app/api/profile/route')).PUT(new Request('http://x/api/profile', { method: 'PUT', body: JSON.stringify(body) }));
const memberPut = async (memberId: string, body: unknown) =>
  (await import('@/app/api/members/[id]/profile/route')).PUT(
    new Request(`http://x/api/members/${memberId}/profile`, { method: 'PUT', body: JSON.stringify(body) }),
    { params: Promise.resolve({ id: memberId }) }
  );
const row = async (id: string) =>
  (await sql(`SELECT first_name, last_name, nickname, email, phone, address_street, address_city, address_state, address_zip,
                     to_char(date_of_birth, 'YYYY-MM-DD') AS birthday FROM members WHERE id = $1`, [id]))[0];
const audit = async (id: string) =>
  sql('SELECT field, old_value, new_value, pushed_to_pco, changed_by FROM member_changes WHERE member_id = $1 ORDER BY field', [id]);

async function currentFields() {
  const res = await profileGet();
  expect(res.status).toBe(200);
  return (await res.json()).profile.fields;
}

// ---------------------------------------------------------------------------

describe('a Planning Center–linked member editing My profile', () => {
  beforeEach(async () => { await connect(); await linkedA1(); as(U.memberA1); });

  it('shows what Planning Center holds, with street and apt apart, and the sign-in email separately', async () => {
    const res = await profileGet();
    const { profile } = await res.json();
    expect(profile.fields).toMatchObject({ street: '1 Old St', unit: 'Apt 9', phone: '(305) 555-0000', email: 'a1@old.example' });
    expect(profile.signInEmail).toBe('memberA1@example.test');
    expect(profile.pcoMode).toBe('pco');
  });

  it('writes to Planning Center first (primary entries only), then our row with what PCO returned, then the log', async () => {
    const f = await currentFields();
    const res = await profilePut({ ...f, nickname: 'Annie', phone: '305 555 1234', email: 'Anna.New@Example.test', street: '2 New Ave' });
    expect(res.status).toBe(200);
    expect((await res.json()).pushedToPco).toBe(true);

    // PCO: person, primary email, primary phone, primary address (street only) — nothing else.
    expect(pco.writes.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      'PATCH /people/v2/people/p1', 'PATCH /people/v2/emails/e1', 'PATCH /people/v2/phone_numbers/ph1', 'PATCH /people/v2/addresses/ad1',
    ]);
    expect(pco.writes.find((c) => c.url.endsWith('/addresses/ad1'))!.body).toEqual({ data: { type: 'Address', attributes: { street_line_1: '2 New Ave' } } });
    for (const c of pco.writes) {
      expect(c.headers['user-agent']).toMatch(/GoodServant/);
      expect(c.headers['x-pco-api-version']).toBe('2025-07-17');
    }
    const p = pco.people.get('p1')!;
    expect(p.phones.find((x) => x.id === 'ph2')).toMatchObject({ number: '(305) 555-9999' }); // other phone untouched
    expect(p.addresses[0]).toMatchObject({ street_line_1: '2 New Ave', street_line_2: 'Apt 9' }); // line 2 kept

    // Our row mirrors PCO: formatted phone, lowercased email, "line1, line2".
    expect(await row(M.A1)).toMatchObject({
      nickname: 'Annie', phone: '(305) 555-1234', email: 'anna.new@example.test', address_street: '2 New Ave, Apt 9',
    });
    expect(await audit(M.A1)).toEqual([
      { field: 'email', old_value: 'a1@old.example', new_value: 'anna.new@example.test', pushed_to_pco: true, changed_by: U.memberA1 },
      { field: 'nickname', old_value: null, new_value: 'Annie', pushed_to_pco: true, changed_by: U.memberA1 },
      // "old" is what the person saw: Planning Center's value, not our stale copy.
      { field: 'phone', old_value: '(305) 555-0000', new_value: '(305) 555-1234', pushed_to_pco: true, changed_by: U.memberA1 },
      { field: 'street', old_value: '1 Old St, Apt 9', new_value: '2 New Ave, Apt 9', pushed_to_pco: true, changed_by: U.memberA1 },
    ]);
  });

  it("catching our copy up with Planning Center isn't logged as the member's change", async () => {
    // Our row says 'A1'; Planning Center says 'Anna'. The member only changes the nickname.
    const f = await currentFields();
    expect(f.first_name).toBe('Anna');
    await profilePut({ ...f, nickname: 'Annie' });
    expect((await row(M.A1)).first_name).toBe('Anna');
    expect((await audit(M.A1)).map((a) => a.field)).toEqual(['nickname']);
  });

  it('the next sync finds nothing to change', async () => {
    const f = await currentFields();
    await profilePut({ ...f, nickname: 'Annie', phone: '3055551234', street: '2 New Ave', unit: 'Unit 3' });
    const before = await row(M.A1);
    // The sync reads the same person from PCO.
    const p = pco.people.get('p1')!;
    const state = newFakePco({
      people: [{
        id: 'p1', first: p.first_name, last: p.last_name, nickname: p.nickname, birthdate: p.birthdate,
        email: String(p.emails[0].address), phone: String(p.phones.find((x) => x.primary)!.number),
        street: `${p.addresses[0].street_line_1}`, city: String(p.addresses[0].city), state: String(p.addresses[0].state), zip: String(p.addresses[0].zip),
      }],
    });
    // The sync fake has no line 2; mirror what the real sync stores ("line1, line2").
    await sql(`UPDATE members SET address_street = $2 WHERE id = $1`, [M.A1, `${p.addresses[0].street_line_1}`]);
    vi.stubGlobal('fetch', vi.fn(fakeFetch(state)));
    const { withChurch } = await import('@/lib/db');
    const { runPcoSync } = await import('@/lib/pco');
    await withChurch(CHURCH.city, () => runPcoSync('tok'));
    const after = await row(M.A1);
    expect({ ...after, address_street: before.address_street }).toEqual(before);
  });

  it('if Planning Center refuses, nothing is saved here and the error says what', async () => {
    pco.refuse.push({ method: 'PATCH', path: /^\/people\/p1$/, status: 403 });
    const before = await row(M.A1);
    const f = await currentFields();
    const res = await profilePut({ ...f, first_name: 'Hacker', phone: '3055551111' });
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ reason: 'pco_rejected', part: 'person', savedParts: [] });
    expect(await row(M.A1)).toEqual(before);
    expect(await audit(M.A1)).toEqual([]);
    expect(pco.people.get('p1')!.phones[0].number).toBe('(305) 555-0000');
  });

  it('if Planning Center refuses part-way, only what it already accepted is mirrored here (and logged)', async () => {
    pco.refuse.push({ method: 'PATCH', path: /^\/phone_numbers\//, status: 422 });
    const f = await currentFields();
    const res = await profilePut({ ...f, nickname: 'Annie', phone: '3055552222', city: 'Doral' });
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ reason: 'pco_rejected', part: 'phone', savedParts: ['person'] });
    expect(await row(M.A1)).toMatchObject({ nickname: 'Annie', first_name: 'Anna', phone: '3055550000', address_city: 'Miami' });
    expect((await audit(M.A1)).map((a) => [a.field, a.pushed_to_pco])).toEqual([['nickname', true]]);
    expect(pco.people.get('p1')!.addresses[0].city).toBe('Miami'); // stopped before the address
  });

  it('never changes the sign-in email', async () => {
    const f = await currentFields();
    await profilePut({ ...f, email: 'contact@elsewhere.example' });
    expect((await sql('SELECT email FROM users WHERE id = $1', [U.memberA1]))[0].email).toBe('memberA1@example.test');
    expect((await row(M.A1)).email).toBe('contact@elsewhere.example');
  });

  it('when only a former admin has connected: nothing is saved, and Settings asks to reconnect', async () => {
    await sql(`DELETE FROM pco_tokens`);
    await connect(U.pastorA); // not an admin
    const f = await currentFields();
    const res = await profilePut({ ...f, nickname: 'X' });
    expect(res.status).toBe(409);
    expect((await res.json()).reason).toBe('pco_needs_reconnect');
    expect(pco.calls).toEqual([]);
  });
});

describe('app-only saves', () => {
  it('a member not in Planning Center is saved here only, and logged as such', async () => {
    await connect();
    as(U.memberA1);
    const f = await currentFields();
    const res = await profilePut({ ...f, phone: '+1 (305) 555-7777', street: '9 Palm Rd', unit: 'Apt 2', city: 'Miami', zip: '33101' });
    expect(res.status).toBe(200);
    expect((await res.json()).pushedToPco).toBe(false);
    expect(pco.calls).toEqual([]);
    expect(await row(M.A1)).toMatchObject({ phone: '+1 (305) 555-7777', address_street: '9 Palm Rd, Apt 2' });
    expect((await audit(M.A1)).every((a) => a.pushed_to_pco === false)).toBe(true);
    // Read back, the street and apt come apart again.
    expect(await currentFields()).toMatchObject({ street: '9 Palm Rd', unit: 'Apt 2' });
  });

  it('a linked member in a church with no Planning Center connection is saved here only', async () => {
    await linkedA1();
    as(U.memberA1);
    const f = await currentFields();
    expect((await profilePut({ ...f, nickname: 'Annie' })).status).toBe(200);
    expect(pco.calls).toEqual([]);
    expect((await row(M.A1)).nickname).toBe('Annie');
  });
});

describe('validation', () => {
  it('rejects bad phone, email, zip, date and a unit with no street; saves nothing', async () => {
    as(U.memberA1);
    const f = await currentFields();
    const before = await row(M.A1);
    const res = await profilePut({ ...f, first_name: '', email: 'nope', phone: '12', zip: '!!', birthday: '2099-01-01', street: '', unit: 'Apt 1' });
    expect(res.status).toBe(400);
    expect((await res.json()).fields).toEqual({
      first_name: 'required', email: 'invalid_email', phone: 'invalid_phone', zip: 'invalid_zip', birthday: 'future_date', unit: 'unit_needs_street',
    });
    expect(await row(M.A1)).toEqual(before);
    const bad = await profilePut({ ...f, birthday: '1990-02-30' });
    expect((await bad.json()).fields).toEqual({ birthday: 'invalid_date' });
  });
});

describe('who may edit a profile', () => {
  it('a member cannot edit someone else', async () => {
    as(U.memberA1);
    const before = await row(M.B1);
    expect((await memberPut(M.B1, { first_name: 'Hacked' })).status).toBe(403);
    expect(await row(M.B1)).toEqual(before);
  });

  it("the group's pastor and admins can; another group's pastor cannot", async () => {
    as(U.pastorA);
    expect((await memberPut(M.A1, { first_name: 'Anna', last_name: 'Pastored' })).status).toBe(200);
    as(U.pastorB);
    expect((await memberPut(M.A1, { first_name: 'Nope' })).status).toBe(403);
    as(U.admin);
    expect((await memberPut(M.A1, { first_name: 'Anna', last_name: 'Admin' })).status).toBe(200);
    expect((await row(M.A1)).last_name).toBe('Admin');
    const log = await sql('SELECT field, new_value, changed_by FROM member_changes WHERE member_id = $1 ORDER BY created_at, field', [M.A1]);
    expect(log).toEqual([
      { field: 'first_name', new_value: 'Anna', changed_by: U.pastorA },
      { field: 'last_name', new_value: 'Pastored', changed_by: U.pastorA },
      { field: 'last_name', new_value: 'Admin', changed_by: U.admin },
    ]);
    // A partial save leaves every other field as it was.
    expect((await row(M.A1)).email).not.toBeNull();
  });

  it("another church's member is not found through this church", async () => {
    as(U.admin);
    expect((await memberPut(M.T1, { first_name: 'X' })).status).toBe(403);
  });

  it('only admins see the change log', async () => {
    as(U.memberA1);
    const f = await currentFields();
    await profilePut({ ...f, nickname: 'A' });
    const { GET } = await import('@/app/api/settings/member-changes/route');
    expect((await GET()).status).toBe(403);
    as(U.admin);
    const { changes } = await (await GET()).json();
    expect(changes[0]).toMatchObject({ field: 'nickname', new_value: 'A', pushed_to_pco: false, changed_by_name: 'memberA1' });
  });

  it('the log is append-only for the app', async () => {
    as(U.memberA1);
    const f = await currentFields();
    await profilePut({ ...f, nickname: 'B' });
    const { withChurch, sql: appSql } = await import('@/lib/db');
    await expect(withChurch(CHURCH.city, () => appSql(`UPDATE member_changes SET new_value = 'x'`))).rejects.toThrow();
    await expect(withChurch(CHURCH.city, () => appSql(`DELETE FROM member_changes`))).rejects.toThrow();
  });
});

describe('the Planning Center connection is only ever a current admin’s', () => {
  it('picks a current admin, ignores a former admin, and reports needs_reconnect', async () => {
    const { withChurch } = await import('@/lib/db');
    const { getPcoConnection } = await import('@/lib/pco');
    const conn = () => withChurch(CHURCH.city, () => getPcoConnection());
    expect(await conn()).toEqual({ state: 'not_connected', userId: null });
    await connect(U.admin);
    expect(await conn()).toEqual({ state: 'connected', userId: U.admin });
    // Demoted: the token stays but is never used.
    await sql(`UPDATE church_memberships SET role = 'member' WHERE user_id = $1 AND church_id = $2`, [U.admin, CHURCH.city]);
    expect(await conn()).toEqual({ state: 'needs_reconnect', userId: null });

    as(U.pastorNone);
    await sql(`UPDATE church_memberships SET role = 'admin' WHERE user_id = $1 AND church_id = $2`, [U.pastorNone, CHURCH.city]);
    as(U.pastorNone);
    const status = await (await import('@/app/api/planning-center/status/route')).GET();
    expect(await status.json()).toEqual({ connected: false, reason: 'needs_reconnect' });
    const sync = await (await import('@/app/api/planning-center/import/route')).POST();
    expect(sync.status).toBe(400);
    expect((await sync.json()).reason).toBe('needs_reconnect');
    expect(pco.calls).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Approve with "create a new member"
// ---------------------------------------------------------------------------

describe('approving with "create a new member"', () => {
  async function pending(email: string, name = 'New Person') {
    const [{ id }] = await sql(`INSERT INTO users (name, email) VALUES ($1, $2) RETURNING id`, [name, email]);
    await sql(`INSERT INTO church_memberships (user_id, church_id, role, status) VALUES ($1, $2, 'member', 'pending')`, [id, CHURCH.city]);
    return String(id);
  }
  const approve = async (body: Record<string, unknown>) => {
    as(U.admin);
    const { POST } = await import('@/app/api/settings/users/approve/route');
    return POST(new Request('http://x/', { method: 'POST', body: JSON.stringify(body) }));
  };
  const memberOf = async (userId: string) => (await sql('SELECT pco_id, email, first_name FROM members WHERE user_id = $1', [userId]))[0] ?? null;
  const status = async (userId: string) => (await sql('SELECT status FROM church_memberships WHERE user_id = $1 AND church_id = $2', [userId, CHURCH.city]))[0].status;

  it('with no match in Planning Center, creates the person there and stores the pco_id', async () => {
    await connect();
    const id = await pending('fresh@example.test', 'Fresh Face');
    const res = await approve({ userId: id, create: true });
    expect(res.status).toBe(200);
    const created = [...pco.people.values()].find((p) => p.first_name === 'Fresh')!;
    expect(created).toMatchObject({ last_name: 'Face' });
    expect(created.emails).toEqual([expect.objectContaining({ address: 'fresh@example.test', primary: true })]);
    expect(await memberOf(id)).toEqual({ pco_id: created.id, email: 'fresh@example.test', first_name: 'Fresh' });
    expect(await status(id)).toBe('active');
  });

  it('with a match, offers to link instead; linking stores that pco_id and creates nothing', async () => {
    await connect();
    pco.add({ id: 'p77', first_name: 'Already', last_name: 'There', emails: [{ id: 'e77', primary: true, address: 'match@example.test' }] });
    const id = await pending('match@example.test');
    const first = await approve({ userId: id, create: true });
    expect(first.status).toBe(409);
    expect(await first.json()).toMatchObject({ reason: 'pco_match', matches: [{ id: 'p77', name: 'Already There' }] });
    expect(await status(id)).toBe('pending');

    const linked = await approve({ userId: id, create: true, pcoPersonId: 'p77' });
    expect(linked.status).toBe(200);
    expect((await memberOf(id)).pco_id).toBe('p77');
    expect(pco.writes).toEqual([]);
  });

  it('"create anyway" creates a new person despite the match', async () => {
    await connect();
    pco.add({ id: 'p78', first_name: 'Other', last_name: 'Person', emails: [{ id: 'e78', primary: true, address: 'dup@example.test' }] });
    const id = await pending('dup@example.test');
    expect((await approve({ userId: id, create: true, pco: 'create' })).status).toBe(200);
    expect((await memberOf(id)).pco_id).toMatch(/^new-/);
  });

  it('if Planning Center refuses, nothing is approved; the admin can retry or approve app-only', async () => {
    await connect();
    pco.refuse.push({ method: 'POST', path: /^\/people$/, status: 403 });
    const id = await pending('refused@example.test');
    const res = await approve({ userId: id, create: true });
    expect(res.status).toBe(502);
    expect((await res.json()).reason).toBe('pco_failed');
    expect(await status(id)).toBe('pending');
    expect(await memberOf(id)).toBeNull();

    const appOnly = await approve({ userId: id, create: true, pco: 'skip' });
    expect(appOnly.status).toBe(200);
    expect(await memberOf(id)).toMatchObject({ pco_id: null });
  });

  it('a church without Planning Center approves as before (no PCO calls)', async () => {
    const id = await pending('nopco@example.test');
    expect((await approve({ userId: id, create: true })).status).toBe(200);
    expect(pco.calls).toEqual([]);
    expect(await memberOf(id)).toMatchObject({ pco_id: null });
  });
});

describe('the nightly sync keeps nickname from Planning Center', () => {
  it('reads it onto the member', async () => {
    await sql(`UPDATE members SET pco_id = 'p1' WHERE id = $1`, [M.A1]);
    const state = newFakePco({ people: [{ id: 'p1', first: 'Anna', last: 'One', nickname: 'Annie' }] });
    vi.stubGlobal('fetch', vi.fn(fakeFetch(state)));
    const { withChurch } = await import('@/lib/db');
    const { runPcoSync } = await import('@/lib/pco');
    await withChurch(CHURCH.city, () => runPcoSync('tok'));
    expect((await row(M.A1)).nickname).toBe('Annie');
  });
});

describe('all new text is in English and Spanish', () => {
  it('every key exists in both languages', () => {
    const en = Object.keys(translations.en);
    const es = Object.keys(translations.es);
    expect(en.filter((k) => !es.includes(k))).toEqual([]);
    expect(es.filter((k) => !en.includes(k))).toEqual([]);
    for (const prefix of ['profile.', 'changes.', 'settings.pcoChoice', 'declined.']) {
      expect(en.some((k) => k.startsWith(prefix)), prefix).toBe(true);
    }
  });
});
