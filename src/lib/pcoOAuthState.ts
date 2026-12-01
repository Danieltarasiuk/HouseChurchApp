import { randomBytes, timingSafeEqual, createHash, createHmac } from 'node:crypto';
import { sharedCookieDomain } from '@/lib/hosts';

/**
 * The Planning Center OAuth connect flow. There is one callback URL, on the
 * auth host (NEXTAUTH_URL, goodservant.app in production), whichever
 * church's Settings the admin started from:
 *
 *   /authorize (on the church's address) makes a random nonce, keeps it in
 *   a short-lived httpOnly cookie, and sends PCO a signed `state` naming the
 *   nonce, the church, the admin and where to return.
 *   /callback (on the apex) accepts a code only when the state's signature
 *   is valid, it has not expired, its nonce matches the cookie (CSRF: this
 *   browser started it), and the signed-in user is that admin; then it
 *   stores the token for that church and returns to its Settings.
 *
 * The cookie is scoped to .goodservant.app in production so the apex can
 * read it; host-only elsewhere (localhost, previews), where the callback is
 * on the same host as /authorize.
 */
export const PCO_STATE_COOKIE = 'pco_oauth_state';
export const PCO_STATE_MAX_AGE_SECONDS = 600;
export const PCO_CALLBACK_PATH = '/api/planning-center/callback';

/**
 * The origin PCO sends the admin back to: the one registered callback on
 * goodservant.app when sign-in is central there; otherwise (localhost,
 * previews) the host the admin is on, where this browser's cookies are.
 */
export function pcoCallbackBase(requestOrigin: string): string {
  const authUrl = process.env.AUTH_URL ?? process.env.NEXTAUTH_URL;
  return sharedCookieDomain(authUrl) ? new URL(authUrl!).origin : requestOrigin;
}

export function newPcoState(): string {
  return randomBytes(32).toString('base64url');
}

/** Cookie options. Lax so the cookie rides PCO's top-level redirect back. */
export function pcoStateCookieOptions(baseUrl: string) {
  const domain = sharedCookieDomain(baseUrl);
  return {
    httpOnly: true,
    secure: baseUrl.startsWith('https://'),
    sameSite: 'lax' as const,
    path: PCO_CALLBACK_PATH,
    maxAge: PCO_STATE_MAX_AGE_SECONDS,
    ...(domain ? { domain } : {}),
  };
}

/** Constant-time compare; false when either side is missing. */
export function pcoStateMatches(returned: string | null | undefined, stored: string | null | undefined): boolean {
  if (!returned || !stored) return false;
  const a = createHash('sha256').update(returned).digest();
  const b = createHash('sha256').update(stored).digest();
  return timingSafeEqual(a, b);
}

/** What the signed state carries. */
export interface PcoStatePayload {
  /** The nonce, also in the cookie. */
  n: string;
  /** Church id the token is for. */
  c: string;
  /** The admin who started it. */
  u: string;
  /** The church's own origin, to return to its Settings. */
  r: string;
  /** Expiry, ms since epoch. */
  e: number;
}

function secret(): string {
  const s = process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET;
  if (!s) throw new Error('NEXTAUTH_SECRET is not set');
  return s;
}

const sign = (body: string) => createHmac('sha256', `pco-state:${secret()}`).update(body).digest('base64url');

export function signPcoState(payload: Omit<PcoStatePayload, 'e'>, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ ...payload, e: now + PCO_STATE_MAX_AGE_SECONDS * 1000 })).toString('base64url');
  return `${body}.${sign(body)}`;
}

/** The payload when the signature is valid and it has not expired; else null. */
export function verifyPcoState(state: string | null | undefined, now = Date.now()): PcoStatePayload | null {
  if (!state) return null;
  const [body, mac, extra] = state.split('.');
  if (!body || !mac || extra !== undefined) return null;
  const expected = Buffer.from(sign(body));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as PcoStatePayload;
    if (typeof p.n !== 'string' || typeof p.c !== 'string' || typeof p.u !== 'string' || typeof p.r !== 'string' || typeof p.e !== 'number') return null;
    return p.e > now ? p : null;
  } catch {
    return null;
  }
}
