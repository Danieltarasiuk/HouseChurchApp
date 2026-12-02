import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { encode } from '@auth/core/jwt';
import { Auth, type AuthConfig } from '@auth/core';
import Credentials from '@auth/core/providers/credentials';

/**
 * Which cookie names the session uses, and that every reader agrees:
 *   - production (central sign-in, NEXTAUTH_URL=https://goodservant.app):
 *     __Secure-gs.* on .goodservant.app; a signed-in request through the
 *     real middleware counts as signed in; the old default names do not, and
 *     are deleted as leftovers (page loads and sign-out)
 *   - local (NEXTAUTH_URL=http://localhost:3000): Auth.js's default,
 *     non-__Secure names, host-only, so http works
 */

const SECRET = 'test-secret-test-secret-test-secret';
const user = { sub: 'u1', id: 'u1', name: 'A', email: 'a@example.test', status: 'active' };

async function sessionJwt(cookieName: string) {
  // Auth.js salts the session JWT with its cookie's name.
  return encode({ token: user, secret: SECRET, salt: cookieName });
}

async function loadModules(nextauthUrl: string) {
  vi.stubEnv('NEXTAUTH_URL', nextauthUrl);
  vi.stubEnv('AUTH_SECRET', SECRET);
  vi.resetModules();
  const middleware = (await import('@/middleware')).default as unknown as (req: NextRequest, ev: unknown) => Promise<Response>;
  const { authConfig, legacyCookieDeletions } = await import('@/lib/auth.config');
  return { middleware, authConfig, legacyCookieDeletions };
}

const page = (url: string, cookie?: string) =>
  new NextRequest(url, { headers: { host: new URL(url).host, ...(cookie ? { cookie } : {}) } });
const signedIn = (res: Response) => res.headers.get('x-middleware-next') === '1' && !res.headers.get('location');

afterAll(() => vi.unstubAllEnvs());

describe('production: central sign-in on goodservant.app', () => {
  let m: Awaited<ReturnType<typeof loadModules>>;
  beforeAll(async () => { m = await loadModules('https://goodservant.app'); });

  it('uses the __Secure-gs.* names on .goodservant.app', () => {
    const c = m.authConfig.cookies!;
    expect([c.sessionToken!.name, c.callbackUrl!.name, c.pkceCodeVerifier!.name, c.state!.name, c.nonce!.name]).toEqual([
      '__Secure-gs.session-token', '__Secure-gs.callback-url', '__Secure-gs.pkce.code_verifier', '__Secure-gs.state', '__Secure-gs.nonce',
    ]);
    expect(c.sessionToken!.options).toMatchObject({ domain: '.goodservant.app', secure: true, httpOnly: true });
    expect(c.csrfToken).toBeUndefined(); // stays Auth.js's host-only __Host- cookie
  });

  it('a signed-in request through the middleware counts as signed in', async () => {
    const jwt = await sessionJwt('__Secure-gs.session-token');
    const res = await m.middleware(page('https://citychurch.goodservant.app/members', `__Secure-gs.session-token=${jwt}`), {});
    expect(signedIn(res)).toBe(true);
  });

  it('without it, the middleware sends the request to central sign-in', async () => {
    const res = await m.middleware(page('https://citychurch.goodservant.app/members'), {});
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get('location')!).origin).toBe('https://goodservant.app');
  });

  it('a session under the old default name is not honoured, and the leftover is deleted', async () => {
    const old = await sessionJwt('__Secure-authjs.session-token');
    const res = await m.middleware(page('https://goodservant.app/login', `__Secure-authjs.session-token=${old}; __Secure-authjs.callback-url=x; __Secure-authjs.session-token.0=y`), {});
    const set = res.headers.getSetCookie();
    for (const name of ['__Secure-authjs.session-token', '__Secure-authjs.callback-url', '__Secure-authjs.session-token.0']) {
      const del = set.find((c) => c.startsWith(`${name}=;`));
      expect(del, name).toMatch(/Max-Age=0/);
      expect(del, name).toMatch(/Secure/);
      expect(del, name).not.toMatch(/Domain=/i); // the leftovers were host-only
    }
    const members = await m.middleware(page('https://citychurch.goodservant.app/members', `__Secure-authjs.session-token=${old}`), {});
    expect(members.status).toBe(307);
  });

  it('does not touch the current cookies', async () => {
    const jwt = await sessionJwt('__Secure-gs.session-token');
    const res = await m.middleware(page('https://goodservant.app/', `__Secure-gs.session-token=${jwt}; __Host-authjs.csrf-token=z`), {});
    expect(res.headers.getSetCookie().filter((c) => /^(__Secure-gs\.|__Host-authjs\.)[^=]*=;/.test(c))).toEqual([]);
  });

  it("the server's auth() reads the same cookie (API routes, Planning Center callback)", async () => {
    const jwt = await sessionJwt('__Secure-gs.session-token');
    const cfg: AuthConfig = { ...m.authConfig, secret: SECRET, trustHost: true, basePath: '/api/auth', providers: [] };
    const read = async (cookie: string) =>
      (await Auth(new Request('https://citychurch.goodservant.app/api/auth/session', { headers: { cookie } }), cfg)).json();
    expect(await read(`__Secure-gs.session-token=${jwt}`)).toMatchObject({ user: { email: 'a@example.test' } });
    expect(await read(`__Secure-authjs.session-token=${await sessionJwt('__Secure-authjs.session-token')}`)).toBeNull();
  });

  it('signing out deletes the leftovers on that host too', async () => {
    vi.doMock('@/lib/auth', () => ({
      handlers: {
        GET: async () => new Response(null),
        POST: async () => new Response(JSON.stringify({ url: 'https://goodservant.app/login' }), {
          headers: { 'set-cookie': '__Secure-gs.session-token=; Path=/; Domain=.goodservant.app; Max-Age=0' },
        }),
      },
    }));
    const { POST } = await import('@/app/api/auth/[...nextauth]/route');
    const cookie = '__Secure-authjs.session-token=a; __Secure-authjs.callback-url=b; __Secure-gs.session-token=c';
    const out = await POST(new NextRequest('https://goodservant.app/api/auth/signout', { method: 'POST', headers: { cookie } }));
    const set = out.headers.getSetCookie();
    expect(set).toContain('__Secure-gs.session-token=; Path=/; Domain=.goodservant.app; Max-Age=0'); // Auth.js's own sign-out kept
    expect(set.filter((c) => c.startsWith('__Secure-authjs.')).map((c) => c.split('=')[0]).sort())
      .toEqual(['__Secure-authjs.callback-url', '__Secure-authjs.session-token']);

    const other = await POST(new NextRequest('https://goodservant.app/api/auth/callback/credentials', { method: 'POST', headers: { cookie } }));
    expect(other.headers.getSetCookie().some((c) => c.startsWith('__Secure-authjs.'))).toBe(false);
    vi.doUnmock('@/lib/auth');
  });
});

describe('local development on http://localhost', () => {
  let m: Awaited<ReturnType<typeof loadModules>>;
  beforeAll(async () => { m = await loadModules('http://localhost:3000'); });

  it("keeps Auth.js's default names (no __Secure- prefix, no Domain), and deletes nothing", () => {
    expect(m.authConfig.cookies).toBeUndefined();
    expect(m.legacyCookieDeletions(['__Secure-authjs.session-token', 'authjs.session-token'])).toEqual([]);
  });

  it('password sign-in over http sets a host-only authjs.session-token that the middleware honours', async () => {
    const cfg: AuthConfig = {
      ...m.authConfig, secret: SECRET, trustHost: true, basePath: '/api/auth',
      providers: [Credentials({ credentials: { email: {}, password: {} }, authorize: async () => ({ id: 'u1', email: 'a@example.test', name: 'A' }) })],
    };
    const origin = 'http://citychurch.localhost:3000';
    const csrf = await Auth(new Request(`${origin}/api/auth/csrf`), cfg);
    const { csrfToken } = await csrf.json();
    const csrfCookie = csrf.headers.getSetCookie().find((c) => c.startsWith('authjs.csrf-token='))!.split(';')[0];
    const res = await Auth(new Request(`${origin}/api/auth/callback/credentials`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: csrfCookie, 'x-auth-return-redirect': '1' },
      body: new URLSearchParams({ csrfToken, email: 'a@example.test', password: 'x', callbackUrl: `${origin}/dashboard` }),
    }), cfg);
    const session = res.headers.getSetCookie().find((c) => c.startsWith('authjs.session-token='))!;
    expect(session).toBeTruthy();
    expect(session).not.toMatch(/Secure|Domain=/i);

    // That cookie is a session to the middleware: this bare test token has no
    // status (the app's jwt callback adds it), so it goes to /pending, not /login.
    const bare = await m.middleware(page(`${origin}/members`, session.split(';')[0]), {});
    expect(new URL(bare.headers.get('location')!).pathname).toBe('/pending');

    // An active session under the default name is signed in, and nothing is deleted.
    const jwt = await sessionJwt('authjs.session-token');
    const viaMiddleware = await m.middleware(page(`${origin}/members`, `authjs.session-token=${jwt}`), {});
    expect(signedIn(viaMiddleware)).toBe(true);
    expect(viaMiddleware.headers.getSetCookie().some((c) => c.includes('Max-Age=0'))).toBe(false);
  });
});
