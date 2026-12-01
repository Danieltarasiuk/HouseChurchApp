import { apexOrigin, classifyHost, isApexPath, safeRedirect } from '@/lib/hosts';
import { isProtectedPath, PENDING_PATH } from '@/lib/protected-paths';

/**
 * What the middleware does with a page request, as a pure function of the
 * host, the path and the session (src/middleware.ts applies it):
 *   www.goodservant.app   -> goodservant.app (308)
 *   goodservant.app       only the landing page, sign-in, the manifest and
 *                         icons; any other path goes to the landing page
 *                         (no church data on the apex)
 *   {slug}.goodservant.app with central sign-in, /login is the apex's,
 *                         returning here afterwards
 *   every host            protected paths (PROTECTED_PATHS) need a session;
 *                         an account waiting for approval sees /pending
 * Unknown churches and members of other churches are handled by the root
 * layout and inChurch(), which can read the database.
 */
export type PageDecision = { type: 'next' } | { type: 'redirect'; url: string; status: 307 | 308 };

export function routePage(input: {
  /** The browser's address, e.g. https://citychurch.goodservant.app/members?x=1 */
  url: string;
  user: { status?: string } | null | undefined;
  /** Sign-in is central on goodservant.app (shared session cookie). */
  centralSignIn: boolean;
  dev: boolean;
}): PageDecision {
  const here = new URL(input.url);
  const path = here.pathname;
  const info = classifyHost(here.host);
  const next: PageDecision = { type: 'next' };
  const to = (url: URL | string, status: 307 | 308 = 307): PageDecision => ({ type: 'redirect', url: String(url), status });

  if (info.kind === 'www') return to(new URL(`${path}${here.search}`, apexOrigin(here.host)!), 308);

  if (info.kind === 'apex') return isApexPath(path) ? next : to(new URL('/', here));

  if (input.centralSignIn && info.kind === 'church' && path === '/login') {
    const login = new URL('/login', apexOrigin(here.host)!);
    const asked = here.searchParams.get('callbackUrl');
    login.searchParams.set('callbackUrl', safeRedirect(asked ?? '/dashboard', here.origin, { dev: input.dev }));
    const error = here.searchParams.get('error');
    if (error) login.searchParams.set('error', error);
    return to(login);
  }

  if (!isProtectedPath(path)) return next;

  if (!input.user) {
    const loginOrigin = input.centralSignIn && info.kind === 'church' ? apexOrigin(here.host)! : here.origin;
    const login = new URL('/login', loginOrigin);
    login.searchParams.set('callbackUrl', here.href);
    return to(login);
  }

  // An account waiting for admin approval sees only the waiting screen.
  // (API routes enforce this separately, from the database.)
  if (input.user.status === 'pending' && path !== PENDING_PATH) return to(new URL(PENDING_PATH, here));
  return next;
}
