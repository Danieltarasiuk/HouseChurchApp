import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { current, setupTestDb, requestHeaders } from './helpers/db';
import { seedChurch, U, CHURCH } from './helpers/fixtures';

vi.mock('@/lib/dbDriver', async () => (await import('./helpers/db')).testDriver);
vi.mock('next/headers', async () => (await import('./helpers/db')).headersMock);

let sessionUser: { id: string } | null = null;
vi.mock('@/lib/auth', () => ({ auth: async () => (sessionUser ? { user: sessionUser } : null) }));

/**
 * Declining a request to join (Settings → accounts waiting for approval):
 * only that church's membership is marked declined, the account and other
 * churches are untouched, the person sees "not approved" with "Ask to join
 * again", and only that church's admins can decline.
 */

const sql = (text: string, params?: unknown[]) => current.db!.sql(text, params);
const as = (id: string | null) => { sessionUser = id ? { id } : null; };
const onHost = (host: string) => requestHeaders.set('host', host);
const TEST = 'test-church.goodservant.app';
const CITY = 'citychurch.goodservant.app';

setupTestDb({ beforeAll, beforeEach, afterEach }, seedChurch);
beforeEach(async () => {
  as(null);
  (await import('@/lib/hostChurch')).clearHostChurchCache();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

/** A new account asking to join the given churches (pending in each). */
async function requester(email: string, churches: string[]) {
  const [{ id }] = await sql(`INSERT INTO users (name, email) VALUES ('Asker', $1) RETURNING id`, [email]);
  for (const c of churches) await sql(`INSERT INTO church_memberships (user_id, church_id, role, status) VALUES ($1, $2, 'member', 'pending')`, [id, c]);
  return String(id);
}
const membership = async (userId: string, churchId: string) =>
  (await sql('SELECT status, declined_by FROM church_memberships WHERE user_id = $1 AND church_id = $2', [userId, churchId]))[0] ?? null;

async function decline(adminId: string, host: string, userId: string) {
  onHost(host);
  as(adminId);
  const { POST } = await import('@/app/api/settings/users/decline/route');
  return POST(new Request('http://x/api/settings/users/decline', { method: 'POST', body: JSON.stringify({ userId }) }));
}
async function askAgain(userId: string, host: string) {
  onHost(host);
  as(userId);
  const { POST } = await import('@/app/api/church/ask-again/route');
  return POST();
}
const pageMode = async () => (await (await import('@/lib/pageChurch')).pageChurch()).mode;

describe('declining a request to join', () => {
  it("marks only this church's membership declined, keeps the account, and shows the person 'not approved'", async () => {
    const id = await requester('asker@example.test', [CHURCH.test]);
    const res = await decline(U.adminT, TEST, id);
    expect(res.status).toBe(200);
    expect(await membership(id, CHURCH.test)).toEqual({ status: 'declined', declined_by: U.adminT });
    expect(await sql('SELECT id FROM users WHERE id = $1', [id])).toHaveLength(1);

    // Gone from the admin's lists (waiting and roles).
    const { GET } = await import('@/app/api/settings/users/route');
    const { users } = await (await GET()).json();
    expect(users.map((u: { id: string }) => u.id)).not.toContain(id);

    // The person: no data, and the "not approved" screen.
    as(id);
    const me = await (await import('@/app/api/me/route')).GET();
    expect(me.status).toBe(403);
    expect((await me.json()).reason).toBe('request_declined');
    expect(await pageMode()).toBe('declined');
  });

  it('cannot be approved while declined, and a Google sign-in keeps it declined', async () => {
    const id = await requester('g-declined@example.test', [CHURCH.test]);
    await decline(U.adminT, TEST, id);
    const { POST } = await import('@/app/api/settings/users/approve/route');
    const approve = await POST(new Request('http://x/', { method: 'POST', body: JSON.stringify({ userId: id, create: true }) }));
    expect(approve.status).toBe(409);
    onHost(TEST);
    await (await import('@/lib/memberLink')).googleSignIn('g-declined@example.test', 'Asker');
    expect((await membership(id, CHURCH.test))?.status).toBe('declined');
  });
});

describe('asking again after a decline', () => {
  it('puts the person back on the waiting list of that church', async () => {
    const id = await requester('again@example.test', [CHURCH.test]);
    await decline(U.adminT, TEST, id);
    const res = await askAgain(id, TEST);
    expect(res.status).toBe(200);
    expect(await membership(id, CHURCH.test)).toEqual({ status: 'pending', declined_by: null });
    expect(await pageMode()).toBe('pending');

    // The admin sees them waiting again.
    onHost(TEST);
    as(U.adminT);
    const { users } = await (await (await import('@/app/api/settings/users/route')).GET()).json();
    expect(users.find((u: { id: string }) => u.id === id)).toMatchObject({ status: 'pending', signup_method: 'google' });
  });

  it('does nothing unless this church declined them', async () => {
    const id = await requester('notdeclined@example.test', [CHURCH.test]);
    expect((await askAgain(id, TEST)).status).toBe(409); // pending, not declined
    expect((await askAgain(U.memberA1, CITY)).status).toBe(409); // active
    expect((await askAgain(id, CITY)).status).toBe(409); // no membership there
    expect((await membership(id, CHURCH.test))?.status).toBe('pending');
  });
});

describe('a decline is per church', () => {
  it("declining in Test Church leaves the same person's CityChurch request waiting", async () => {
    const id = await requester('two-churches@example.test', [CHURCH.test, CHURCH.city]);
    await decline(U.adminT, TEST, id);
    expect((await membership(id, CHURCH.test))?.status).toBe('declined');
    expect((await membership(id, CHURCH.city))?.status).toBe('pending');

    onHost(CITY);
    as(id);
    expect(await pageMode()).toBe('pending');
    onHost(TEST);
    expect(await pageMode()).toBe('declined');
  });

  it("an admin of one church cannot decline another church's request", async () => {
    const id = await requester('only-test@example.test', [CHURCH.test]);
    // CityChurch's admin on CityChurch's address: not pending there.
    expect((await decline(U.admin, CITY, id)).status).toBe(409);
    // ...or on Test Church's address: no access to that church.
    expect((await decline(U.admin, TEST, id)).status).toBe(403);
    expect((await membership(id, CHURCH.test))?.status).toBe('pending');
  });
});

describe('only admins can decline', () => {
  it.each([['leaderT', U.leaderT], ['memberT', U.memberT]])('%s gets 403', async (_label, who) => {
    const id = await requester(`by-${_label}@example.test`, [CHURCH.test]);
    expect((await decline(who, TEST, id)).status).toBe(403);
    expect((await membership(id, CHURCH.test))?.status).toBe('pending');
  });

  it('signed out gets 401', async () => {
    const id = await requester('anon@example.test', [CHURCH.test]);
    onHost(TEST);
    as(null);
    const { POST } = await import('@/app/api/settings/users/decline/route');
    expect((await POST(new Request('http://x/', { method: 'POST', body: JSON.stringify({ userId: id }) }))).status).toBe(401);
  });
});
