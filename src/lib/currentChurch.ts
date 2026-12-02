import { cookies } from 'next/headers';
import {
  isUuid, systemListChurches, systemListMemberships, systemUserAccess, type Membership,
} from '@/lib/system';
import { classifyHost, isAllowedRedirectUrl, sharedCookieDomain } from '@/lib/hosts';
import { SHARED_CALLBACK_URL_COOKIE } from '@/lib/auth.config';
import { churchIdForSlug, resolveHostChurch, type HostChurch } from '@/lib/hostChurch';

/**
 * Which church a request is in: the one function every entry point uses
 * (API routes through inChurch(), the session, the root layout).
 *
 *   1. The host. On {slug}.goodservant.app the church is that one, and only
 *      for its members and platform admins: anyone else gets no church (the
 *      "no access" page, 403 from every API), never a different church's
 *      data. goodservant.app itself and unknown addresses have no church.
 *   2. Elsewhere (preview deployments, the legacy alias before its redirect
 *      is on, 127.0.0.1): the kinly-church cookie set by the switcher,
 *      honoured only for a church the user belongs to or as a platform
 *      admin, then the user's first active membership.
 */

export const CHURCH_COOKIE = 'kinly-church';
export const CHURCH_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

/** The church the switcher last chose in this browser, if it looks valid. */
export async function readChurchCookie(): Promise<string | null> {
  try {
    const value = (await cookies()).get(CHURCH_COOKIE)?.value;
    return isUuid(value) ? value : null;
  } catch {
    return null; // outside a request (scripts, tests without a cookie)
  }
}

export interface ResolvedChurch {
  churchId: string;
  /** The user's role and status there (a platform admin is always an active admin). */
  role: Membership['role'];
  status: Membership['status'];
  isPlatformAdmin: boolean;
}

/**
 * Pure choice, given what the user can open:
 *   1. the requested church, if they belong to it or are a platform admin
 *      (strict: the host fixed it, so this church or none)
 *   2. their first active membership
 *   3. their first pending membership (they see the waiting screen), then
 *      any (declined: they see "not approved" and can ask again)
 *   4. a platform admin with no membership: the oldest church
 */
export function pickChurch(input: {
  memberships: Pick<Membership, 'churchId' | 'role' | 'status'>[];
  isPlatformAdmin: boolean;
  churchIds: string[];
  requested: string | null;
  strict?: boolean;
}): ResolvedChurch | null {
  const { memberships, isPlatformAdmin, churchIds, requested, strict } = input;
  const as = (churchId: string): ResolvedChurch => {
    const m = memberships.find((x) => x.churchId === churchId);
    return isPlatformAdmin
      ? { churchId, role: 'admin', status: 'active', isPlatformAdmin }
      : { churchId, role: m!.role, status: m!.status, isPlatformAdmin };
  };
  if (requested && (memberships.some((m) => m.churchId === requested) || (isPlatformAdmin && churchIds.includes(requested)))) {
    return as(requested);
  }
  if (strict) return null;
  const active = memberships.find((m) => m.status === 'active');
  if (active) return as(active.churchId);
  const waiting = memberships.find((m) => m.status === 'pending');
  if (waiting) return as(waiting.churchId);
  if (memberships[0]) return as(memberships[0].churchId);
  if (isPlatformAdmin && churchIds[0]) return as(churchIds[0]);
  return null;
}

/**
 * What the host asks for: a fixed church (strict), no church at all
 * (strict, nothing requested), or the older rules (the cookie).
 */
export async function requestedChurch(host?: HostChurch): Promise<{ requested: string | null; strict: boolean; host: HostChurch }> {
  const h = host ?? (await resolveHostChurch());
  if (h.kind === 'church') return { requested: h.churchId, strict: true, host: h };
  if (h.kind === 'apex' || h.kind === 'not_found') return { requested: null, strict: true, host: h };
  return { requested: await readChurchCookie(), strict: false, host: h };
}

/**
 * The church this user's request is in, or null: they belong to none, or
 * the host names a church they cannot open, or the host has no church.
 * `requested` (the switcher's POST) applies only where the host does not
 * fix the church.
 */
export async function resolveChurchForUser(userId: string, requested?: string | null): Promise<ResolvedChurch | null> {
  const req = await requestedChurch();
  if (req.strict && !req.requested) return null;
  const access = await systemUserAccess(userId);
  if (!access) return null;
  const memberships = await systemListMemberships(userId);
  const churchIds = !access.isPlatformAdmin ? []
    : req.strict ? [req.requested!] : (await systemListChurches()).map((c) => c.id);
  return pickChurch({
    memberships,
    isPlatformAdmin: access.isPlatformAdmin,
    churchIds,
    requested: req.strict ? req.requested : requested === undefined ? req.requested : requested,
    strict: req.strict,
  });
}

/**
 * Auth.js keeps the validated post-sign-in URL in this cookie during sign-in:
 * the shared name with central sign-in (auth.config.ts), else its defaults.
 * Never the default name on goodservant.app, which may be a stale leftover.
 */
const CALLBACK_URL_COOKIES = () => (sharedCookieDomain(process.env.AUTH_URL ?? process.env.NEXTAUTH_URL)
  ? [SHARED_CALLBACK_URL_COOKIE]
  : ['__Secure-authjs.callback-url', 'authjs.callback-url']);

/**
 * On goodservant.app (central sign-in) the church being signed in to is the
 * one the sign-in will return to: the callbackUrl, which Auth.js has
 * already checked against the redirect allowlist. Null when it is not a
 * church address.
 */
async function churchFromSignInReturn(): Promise<string | null> {
  let value: string | undefined;
  try {
    const jar = await cookies();
    value = CALLBACK_URL_COOKIES().map((n) => jar.get(n)?.value).find(Boolean);
  } catch {
    return null;
  }
  if (!value || !isAllowedRedirectUrl(value, { dev: process.env.NODE_ENV !== 'production' })) return null;
  const info = classifyHost(new URL(value).host);
  return info.kind === 'church' ? churchIdForSlug(info.slug) : null;
}

/**
 * The church a visitor is signing up to or signing in to:
 *   {slug}.goodservant.app: that church (null if it does not exist)
 *   goodservant.app: the church the sign-in returns to, else none (the
 *     account is created with no church; the landing page says so)
 *   elsewhere: the switcher cookie's church if it exists, else the first.
 */
export async function resolveSignupChurch(): Promise<string | null> {
  const host = await resolveHostChurch();
  if (host.kind === 'church') return host.churchId;
  if (host.kind === 'not_found') return null;
  if (host.kind === 'apex') return churchFromSignInReturn();
  const churches = await systemListChurches();
  const requested = await readChurchCookie();
  if (requested && churches.some((c) => c.id === requested)) return requested;
  return churches[0]?.id ?? null;
}
