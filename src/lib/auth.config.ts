import type { NextAuthConfig } from 'next-auth';
import { safeRedirect, sharedCookieDomain } from '@/lib/hosts';

/**
 * The Auth.js settings the middleware (Edge runtime) and the full instance
 * (auth.ts) share. Dependency-free apart from hosts.ts, so it runs on Edge.
 *
 * Sign-in is central on goodservant.app (NEXTAUTH_URL). There the session
 * cookie is scoped to .goodservant.app, so one sign-in covers every church's
 * subdomain and signing out anywhere signs out everywhere. Everywhere else
 * (localhost, previews) it stays a host-only cookie.
 */

const AUTH_URL = process.env.AUTH_URL ?? process.env.NEXTAUTH_URL;
const COOKIE_DOMAIN = sharedCookieDomain(AUTH_URL);
const DEV = process.env.NODE_ENV !== 'production';

/**
 * The session, and the cookies a Google sign-in carries from where it
 * started (any church's subdomain) to the callback on goodservant.app.
 * Secure names, since sharedCookieDomain() is only set for https. The CSRF
 * cookie keeps its default __Host- name: host-only, which is what it checks.
 *
 * Names of their own, not Auth.js's defaults: before central sign-in,
 * goodservant.app served the app with host-only cookies under the default
 * names. A browser that still has one sends it alongside the shared cookie
 * of the same name, older first, and Auth.js reads the first. A stale
 * callback-url then sent Google sign-ins to the landing page instead of the
 * church they started from (and a stale session-token could outlive sign-out).
 * With distinct names the leftovers are simply ignored.
 */
export const SHARED_COOKIE_PREFIX = '__Secure-gs.';
export const SHARED_CALLBACK_URL_COOKIE = `${SHARED_COOKIE_PREFIX}callback-url`;

/** Auth.js's default secure names: on goodservant.app, only ever leftovers. */
export const LEGACY_AUTH_COOKIE_PREFIX = '__Secure-authjs.';

/**
 * Set-Cookie values that delete the leftover default-named Auth.js cookies
 * among `cookieNames` (chunked session tokens included) on the current host,
 * when sign-in is central. They were host-only, so no Domain. Empty
 * elsewhere (localhost and previews use the default names for real).
 */
export function legacyCookieDeletions(cookieNames: string[]): string[] {
  if (!COOKIE_DOMAIN) return [];
  return cookieNames
    .filter((n) => n.startsWith(LEGACY_AUTH_COOKIE_PREFIX))
    .map((n) => `${n}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure; HttpOnly; SameSite=Lax`);
}

function sharedCookies(domain: string): NonNullable<NextAuthConfig['cookies']> {
  const options = { httpOnly: true, sameSite: 'lax' as const, path: '/', secure: true, domain };
  const short = { ...options, maxAge: 60 * 15 };
  return {
    sessionToken: { name: `${SHARED_COOKIE_PREFIX}session-token`, options },
    callbackUrl: { name: SHARED_CALLBACK_URL_COOKIE, options },
    pkceCodeVerifier: { name: `${SHARED_COOKIE_PREFIX}pkce.code_verifier`, options: short },
    state: { name: `${SHARED_COOKIE_PREFIX}state`, options: short },
    nonce: { name: `${SHARED_COOKIE_PREFIX}nonce`, options },
  };
}

export const authConfig: NextAuthConfig = {
  pages: {
    signIn: '/login',
    // Send auth failures back to our own login page as ?error=<code>
    // instead of NextAuth's bare built-in "Access Denied" page.
    error: '/login',
  },
  ...(COOKIE_DOMAIN ? { cookies: sharedCookies(COOKIE_DOMAIN) } : {}),
  callbacks: {
    // Where to go after sign-in or sign-out: only goodservant.app and its
    // subdomains (and localhost in development). Anything else lands on the
    // auth host's own page instead (no open redirect).
    async redirect({ url, baseUrl }) {
      return safeRedirect(url, baseUrl, { dev: DEV });
    },
    // The middleware only reads the token the full instance (auth.ts) wrote:
    // token.status is 'pending' when the account has no active membership in
    // any church (and is not a platform admin).
    async session({ session, token }) {
      if (session.user) {
        (session.user as { status?: string }).status = (token.status as string) ?? 'pending';
      }
      return session;
    },
  },
  providers: [], // populated in auth.ts
};
