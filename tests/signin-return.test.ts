import { describe, it, expect, beforeAll, vi } from 'vitest';
import { Auth, type AuthConfig } from '@auth/core';
import Credentials from '@auth/core/providers/credentials';

/**
 * After signing in on goodservant.app, the user returns to the church they
 * started from (the callbackUrl), on both paths, through Auth.js's real
 * request handling with central sign-in configured:
 *   - Google: the return address rides a cookie from the start of the flow
 *     to the callback, so a stale host-only cookie of the same name (left on
 *     goodservant.app from before central sign-in) must not win
 *   - password: the address is posted with the form
 * Anything not on the allowlist lands on goodservant.app.
 */

const APEX = 'https://goodservant.app';
const CHURCH = 'https://citychurch.goodservant.app/dashboard';
const STALE = 'https://goodservant.app';

let authConfig: typeof import('@/lib/auth.config').authConfig;
let SHARED_CALLBACK_URL_COOKIE: string;

beforeAll(async () => {
  vi.stubEnv('NEXTAUTH_URL', APEX);
  vi.resetModules();
  ({ authConfig, SHARED_CALLBACK_URL_COOKIE } = await import('@/lib/auth.config'));
});

const config = (overrides: Partial<AuthConfig> = {}): AuthConfig => ({
  ...authConfig,
  secret: 'test-secret-test-secret-test-secret',
  trustHost: true,
  basePath: '/api/auth',
  providers: [
    Credentials({ credentials: { email: {}, password: {} }, authorize: async () => ({ id: 'u1', email: 'a@example.test', name: 'A' }) }),
    {
      // Google's shape without its discovery document: explicit endpoints.
      id: 'google', name: 'Google', type: 'oauth',
      authorization: 'https://accounts.example.test/auth',
      token: 'https://accounts.example.test/token',
      userinfo: 'https://accounts.example.test/userinfo',
      clientId: 'id', clientSecret: 'secret', checks: ['pkce', 'state'],
    },
  ],
  ...overrides,
});

const cookieHeader = (pairs: [string, string][]) => pairs.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; ');

/** The return address Auth.js resolves from the request's cookies (what the OAuth callback redirects to). */
async function resolvedReturn(cookies: [string, string][], cfg = config()) {
  // GET /signin with pages.signIn set redirects to it carrying options.callbackUrl,
  // computed exactly as at the OAuth callback (createCallbackUrl, from the cookie).
  const res = await Auth(new Request(`${APEX}/api/auth/signin`, { headers: { cookie: cookieHeader(cookies) } }), cfg);
  return new URL(res.headers.get('location')!, APEX).searchParams.get('callbackUrl');
}

describe('Google sign-in returns to the church it started from', () => {
  it('starting the flow stores the church address in the shared cookie, scoped to .goodservant.app', async () => {
    const csrf = await Auth(new Request(`${APEX}/api/auth/csrf`), config());
    const { csrfToken } = await csrf.json();
    const csrfCookie = csrf.headers.getSetCookie().find((c) => c.includes('csrf-token'))!.split(';')[0];
    const res = await Auth(new Request(`${APEX}/api/auth/signin/google`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: `${csrfCookie}; authjs.callback-url=${encodeURIComponent(STALE)}`, 'x-auth-return-redirect': '1' },
      body: new URLSearchParams({ csrfToken, callbackUrl: CHURCH }),
    }), config());
    const set = res.headers.getSetCookie().find((c) => c.startsWith(`${SHARED_CALLBACK_URL_COOKIE}=`))!;
    expect(decodeURIComponent(set.split(';')[0].split('=')[1])).toBe(CHURCH);
    expect(set).toMatch(/Domain=\.goodservant\.app/i);
    expect(new URL((await res.json()).url).host).toBe('accounts.example.test');
  });

  it('a stale host-only cookie under the old default name does not win', async () => {
    // As the browser sends them: the older (host-only, default name) first.
    expect(await resolvedReturn([['__Secure-authjs.callback-url', STALE], [SHARED_CALLBACK_URL_COOKIE, CHURCH]])).toBe(CHURCH);
  });

  it('(control) with one shared name, the older stale cookie would have won', async () => {
    const sameName = config({
      cookies: { callbackUrl: { name: '__Secure-authjs.callback-url', options: { httpOnly: true, sameSite: 'lax', path: '/', secure: true, domain: '.goodservant.app' } } },
    });
    expect(await resolvedReturn([['__Secure-authjs.callback-url', STALE], ['__Secure-authjs.callback-url', CHURCH]], sameName)).toBe(STALE);
  });

  it('a return address off the allowlist lands on goodservant.app', async () => {
    expect(await resolvedReturn([[SHARED_CALLBACK_URL_COOKIE, 'https://evil.example/']])).toBe(APEX);
    expect(await resolvedReturn([[SHARED_CALLBACK_URL_COOKIE, 'https://goodservant.app.evil.example/']])).toBe(APEX);
  });
});

describe('password sign-in returns to the church it started from', () => {
  async function passwordSignIn(callbackUrl: string, extraCookies: [string, string][] = []) {
    const csrf = await Auth(new Request(`${APEX}/api/auth/csrf`), config());
    const { csrfToken } = await csrf.json();
    const csrfCookie = csrf.headers.getSetCookie().find((c) => c.includes('csrf-token'))!.split(';')[0];
    const res = await Auth(new Request(`${APEX}/api/auth/callback/credentials`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        cookie: [csrfCookie, cookieHeader(extraCookies)].filter(Boolean).join('; '),
        'x-auth-return-redirect': '1',
      },
      body: new URLSearchParams({ csrfToken, callbackUrl, email: 'a@example.test', password: 'x' }),
    }), config());
    return { url: (await res.json()).url as string, setCookies: res.headers.getSetCookie() };
  }

  it('returns to the church, even with a stale callback cookie, and the session covers every church', async () => {
    const { url, setCookies } = await passwordSignIn(CHURCH, [['__Secure-authjs.callback-url', STALE]]);
    expect(url).toBe(CHURCH);
    const session = setCookies.find((c) => c.startsWith('__Secure-gs.session-token='))!;
    expect(session).toMatch(/Domain=\.goodservant\.app/i);
  });

  it('a return address off the allowlist lands on goodservant.app', async () => {
    expect((await passwordSignIn('https://evil.example/x')).url).toBe(APEX);
  });
});
