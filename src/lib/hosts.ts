/**
 * Which kind of host a request came in on, and the URLs between hosts.
 *
 *   goodservant.app             the apex: landing page and central sign-in
 *   {slug}.goodservant.app      one church
 *   localhost / {slug}.localhost  the same two, for local development
 *   house-church-app.vercel.app the legacy production alias (redirected to
 *                               citychurch when LEGACY_REDIRECT=true)
 *   anything else               preview deployments, 127.0.0.1: the church
 *                               comes from the older rules (switcher cookie,
 *                               first membership), so previews keep working
 *
 * Pure and dependency-free: the middleware (Edge runtime), next.config.ts and
 * the server all import it.
 */

export const ROOT_DOMAIN = 'goodservant.app';
export const DEV_ROOT_DOMAIN = 'localhost';
export const LEGACY_HOST = 'house-church-app.vercel.app';
/** The church the legacy alias always served. */
export const LEGACY_CHURCH_SLUG = 'citychurch';

/** Subdomains that can never be churches (a church must not be created with these). */
export const RESERVED_SLUGS = [
  'www', 'app', 'api', 'admin', 'auth', 'mail', 'help', 'status', 'docs', 'blog', 'static',
] as const;

const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Same rule as the churches.slug CHECK constraint. */
export const isValidSlugFormat = (slug: string): boolean => SLUG_RE.test(slug) && slug.length <= 63;

export const isReservedSlug = (slug: string): boolean =>
  (RESERVED_SLUGS as readonly string[]).includes(slug.toLowerCase());

/** A slug a church may use: valid, and not reserved. */
export const isAllowedChurchSlug = (slug: string): boolean => isValidSlugFormat(slug) && !isReservedSlug(slug);

export type HostInfo =
  /** goodservant.app or localhost: no church. */
  | { kind: 'apex'; root: string }
  /** {slug}.goodservant.app: this church (it may not exist; the server checks). */
  | { kind: 'church'; slug: string; root: string }
  /** www.{root}: sent to the apex. */
  | { kind: 'www'; root: string }
  /** Under our domain but never a church (reserved, nested, malformed). */
  | { kind: 'invalid'; root: string }
  /** The legacy alias, house-church-app.vercel.app. */
  | { kind: 'legacy' }
  /** Previews, 127.0.0.1, missing host: the church comes from the older rules. */
  | { kind: 'other' };

/** "Citychurch.GoodServant.app:443" -> "citychurch.goodservant.app". */
export function hostname(rawHost: string | null | undefined): string {
  if (!rawHost) return '';
  const first = rawHost.split(',')[0].trim().toLowerCase();
  // IPv6 literal "[::1]:3000"
  if (first.startsWith('[')) return first.slice(0, first.indexOf(']') + 1);
  return first.replace(/:\d+$/, '').replace(/\.$/, '');
}

export function classifyHost(rawHost: string | null | undefined): HostInfo {
  const name = hostname(rawHost);
  if (!name) return { kind: 'other' };
  if (name === LEGACY_HOST) return { kind: 'legacy' };
  for (const root of [ROOT_DOMAIN, DEV_ROOT_DOMAIN]) {
    if (name === root) return { kind: 'apex', root };
    if (!name.endsWith(`.${root}`)) continue;
    const sub = name.slice(0, -(root.length + 1));
    if (sub === 'www') return { kind: 'www', root };
    if (sub.includes('.') || !isValidSlugFormat(sub) || isReservedSlug(sub)) return { kind: 'invalid', root };
    return { kind: 'church', slug: sub, root };
  }
  return { kind: 'other' };
}

/** Vercel deployment URLs other than the legacy production alias. Never redirected. */
export const isPreviewHost = (rawHost: string | null | undefined): boolean => {
  const name = hostname(rawHost);
  return name.endsWith('.vercel.app') && name !== LEGACY_HOST;
};

/**
 * Where a request on the legacy alias goes when LEGACY_REDIRECT=true, or
 * null to serve it as before. Only the alias itself: preview deployments
 * (other *.vercel.app hosts) are never redirected.
 */
export function legacyRedirectTarget(
  rawHost: string | null | undefined,
  pathAndQuery: string,
  env: { LEGACY_REDIRECT?: string }
): string | null {
  if (env.LEGACY_REDIRECT !== 'true') return null;
  if (hostname(rawHost) !== LEGACY_HOST) return null;
  const path = pathAndQuery.startsWith('/') ? pathAndQuery : `/${pathAndQuery}`;
  return `https://${LEGACY_CHURCH_SLUG}.${ROOT_DOMAIN}${path}`;
}

/**
 * next.config.ts redirects for the legacy alias: permanent (308) to the same
 * path and query on citychurch.goodservant.app, only when
 * LEGACY_REDIRECT=true at build time, only for that exact host (preview
 * deployments never match), and never for the cron endpoint, which Vercel
 * Cron calls without following redirects.
 */
export function legacyRedirects(env: { LEGACY_REDIRECT?: string }) {
  if (env.LEGACY_REDIRECT !== 'true') return [];
  return [
    {
      source: '/:path((?!api/cron/).*)',
      has: [{ type: 'host' as const, value: LEGACY_HOST.replace(/\./g, '\\.') }],
      destination: `https://${LEGACY_CHURCH_SLUG}.${ROOT_DOMAIN}/:path`,
      permanent: true,
    },
  ];
}

/** The port in a Host header, if any ("localhost:3000" -> ":3000"). */
function portOf(rawHost: string | null | undefined): string {
  const m = (rawHost ?? '').split(',')[0].trim().match(/:(\d+)$/);
  return m ? `:${m[1]}` : '';
}

/**
 * The origin of a host under one of our roots, built from the current
 * request's host so local development keeps its port and http.
 *   churchOrigin('test', 'citychurch.localhost:3000') -> 'http://test.localhost:3000'
 *   churchOrigin('test', 'goodservant.app')           -> 'https://test.goodservant.app'
 * Null on a host that is not under our roots (previews: no subdomains there).
 */
export function churchOrigin(slug: string, currentRawHost: string | null | undefined): string | null {
  const info = classifyHost(currentRawHost);
  if (info.kind !== 'apex' && info.kind !== 'church' && info.kind !== 'www' && info.kind !== 'invalid') return null;
  if (!isAllowedChurchSlug(slug)) return null;
  return info.root === ROOT_DOMAIN
    ? `https://${slug}.${ROOT_DOMAIN}`
    : `http://${slug}.${DEV_ROOT_DOMAIN}${portOf(currentRawHost)}`;
}

/** The apex origin for the current host's root (null off our roots). */
export function apexOrigin(currentRawHost: string | null | undefined): string | null {
  const info = classifyHost(currentRawHost);
  if (info.kind === 'legacy' || info.kind === 'other') return null;
  return info.root === ROOT_DOMAIN ? `https://${ROOT_DOMAIN}` : `http://${DEV_ROOT_DOMAIN}${portOf(currentRawHost)}`;
}

/**
 * The session cookie's Domain: ".goodservant.app" when sign-in is central on
 * goodservant.app (NEXTAUTH_URL), so one sign-in covers every church.
 * Undefined (a host-only cookie) everywhere else: localhost, previews.
 */
export function sharedCookieDomain(authUrl: string | undefined): string | undefined {
  if (!authUrl) return undefined;
  try {
    const { hostname: h, protocol } = new URL(authUrl);
    return h === ROOT_DOMAIN && protocol === 'https:' ? `.${ROOT_DOMAIN}` : undefined;
  } catch {
    return undefined;
  }
}

/**
 * True when `url` may be the target of a redirect after sign-in, sign-out or
 * Planning Center connect: https goodservant.app and its subdomains; in
 * development also http(s) localhost and *.localhost (any port). Never
 * another host, a protocol-relative URL, or credentials in the URL.
 */
export function isAllowedRedirectUrl(url: string, opts: { dev: boolean }): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password) return false;
  const name = parsed.hostname.toLowerCase();
  const underRoot = name === ROOT_DOMAIN || name.endsWith(`.${ROOT_DOMAIN}`);
  if (underRoot && parsed.protocol === 'https:' && !parsed.port) return true;
  if (opts.dev && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
    return name === DEV_ROOT_DOMAIN || name.endsWith(`.${DEV_ROOT_DOMAIN}`);
  }
  return false;
}

/**
 * Auth.js redirect callback: a relative path stays on baseUrl; an absolute
 * URL is allowed if it is baseUrl's own origin or passes the allowlist;
 * anything else falls back to baseUrl.
 */
export function safeRedirect(url: string, baseUrl: string, opts: { dev: boolean }): string {
  if (url.startsWith('/') && !url.startsWith('//') && !url.startsWith('/\\')) return `${baseUrl}${url}`;
  try {
    if (new URL(url).origin === new URL(baseUrl).origin) return url;
  } catch {
    return baseUrl;
  }
  return isAllowedRedirectUrl(url, opts) ? url : baseUrl;
}

/** Paths the apex serves; everything else there goes to the landing page. */
export function isApexPath(pathname: string): boolean {
  return pathname === '/'
    || pathname === '/login'
    || pathname === '/manifest.webmanifest'
    || pathname.startsWith('/icons/')
    || pathname === '/favicon.ico';
}
