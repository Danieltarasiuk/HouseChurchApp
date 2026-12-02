import NextAuth from 'next-auth';
import { NextResponse } from 'next/server';
import { authConfig, legacyCookieDeletions } from '@/lib/auth.config';
import { sharedCookieDomain } from '@/lib/hosts';
import { routePage } from '@/lib/pageRouting';

const { auth } = NextAuth(authConfig);

/** Sign-in is central on goodservant.app: one session cookie for every church. */
const CENTRAL_SIGN_IN = !!sharedCookieDomain(process.env.AUTH_URL ?? process.env.NEXTAUTH_URL);
const DEV = process.env.NODE_ENV !== 'production';

/**
 * Every page request: the host and session rules in src/lib/pageRouting.ts.
 * (The legacy alias is redirected in next.config.ts, so that API paths are
 * covered too.)
 *
 * Auth.js hands this function a request whose URL has been rewritten to
 * NEXTAUTH_URL's origin, so the address the browser used is rebuilt from
 * the Host header.
 *
 * Next.js requires this matcher to be a static literal — it is read by
 * build-time static analysis, not evaluated. Building it from the shared
 * array makes Next.js log "can't recognize the exported `config` field",
 * still report a successful build, and silently fall back to matching every
 * route. So the catch-all stays, and PROTECTED_PATHS remains the only place
 * a route is declared protected. API routes are excluded because each one
 * authenticates itself with auth() and checks its own church and role.
 */
export default auth((req) => {
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? req.nextUrl.host;
  const proto = req.headers.get('x-forwarded-proto')?.split(',')[0].trim() || req.nextUrl.protocol.replace(':', '');
  const decision = routePage({
    url: `${proto}://${host}${req.nextUrl.pathname}${req.nextUrl.search}`,
    user: req.auth?.user as { status?: string } | undefined,
    centralSignIn: CENTRAL_SIGN_IN,
    dev: DEV,
  });
  const res = decision.type === 'redirect' ? NextResponse.redirect(decision.url, decision.status) : NextResponse.next();
  // Leftover default-named Auth.js cookies from before central sign-in
  // (ignored, see auth.config.ts): delete them from this host.
  for (const c of legacyCookieDeletions(req.cookies.getAll().map((x) => x.name))) res.headers.append('set-cookie', c);
  return res;
});

export const config = {
  matcher: ['/((?!api|_next/static|_next/image|favicon.ico).*)'],
};
