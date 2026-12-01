/**
 * The single source of truth for which routes require a signed-in user.
 *
 * This module MUST stay dependency-free. It is imported by the middleware
 * (src/lib/pageRouting.ts), which runs in the Edge runtime and therefore
 * cannot pull in the database client or anything else Node-only.
 *
 * Next.js requires the middleware's `config.matcher` to be a static literal
 * it can analyse at build time, so the matcher cannot be computed from this
 * array. Instead middleware.ts declares a catch-all matcher and
 * routePage() makes every path decision from this list, which keeps the
 * list authoritative rather than duplicated.
 */
export const PROTECTED_PATHS = [
  '/dashboard',
  '/discipleship',
  '/incubator',
  '/groups',
  '/members',
  '/attendance',
  '/prayer',
  '/pastoral',
  '/calendar',
  '/events',
  '/settings',
  '/profile',
  '/pending',
] as const;

/** Where a signed-in account waiting for admin approval is sent. */
export const PENDING_PATH = '/pending';

/**
 * True when `pathname` is a protected route or one of its sub-routes.
 *
 * Matches the segment boundary rather than a bare prefix, so `/members`
 * and `/members/abc` are protected while a hypothetical `/members-public`
 * would not be. This mirrors how the Next.js pattern `/members/:path*`
 * behaves, keeping the two layers in agreement.
 */
export function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}
