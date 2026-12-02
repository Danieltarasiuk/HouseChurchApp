import { headers } from 'next/headers';
import { classifyHost } from '@/lib/hosts';
import { systemFindChurchIdBySlug } from '@/lib/system';

/**
 * The church a request's host names, read on the server (route handlers,
 * server components, the session callback). The first rule of
 * resolveChurchForUser(): on {slug}.goodservant.app the church is fixed by
 * the address, and nobody gets another church's data there.
 */

export type HostChurch =
  /** {slug}.goodservant.app for a church that exists. */
  | { kind: 'church'; churchId: string; slug: string; host: string }
  /** Under our domain, but no church has this address (or it can never be one). */
  | { kind: 'not_found'; host: string }
  /** goodservant.app itself: the landing page, never church data. */
  | { kind: 'apex'; host: string }
  /** Previews, the legacy alias, 127.0.0.1: the older rules (cookie, first membership). */
  | { kind: 'any'; host: string | null };

/** The Host the browser used (Vercel sets x-forwarded-host to it). */
export function hostFromHeaders(h: Pick<Headers, 'get'>): string | null {
  return h.get('x-forwarded-host') ?? h.get('host');
}

export async function readRequestHost(): Promise<string | null> {
  try {
    return hostFromHeaders(await headers());
  } catch {
    return null; // outside a request (scripts)
  }
}

/**
 * slug -> church id, for a short while per server instance: every API call
 * resolves its church, and a church's slug practically never changes.
 * Unknown slugs are cached too, so a mistyped address cannot hammer the
 * database. Only the id is cached; settings are always read fresh.
 */
const SLUG_TTL_MS = 30_000;
const slugCache = new Map<string, { id: string | null; at: number }>();

export function clearHostChurchCache() {
  slugCache.clear();
}

export async function churchIdForSlug(slug: string): Promise<string | null> {
  const hit = slugCache.get(slug);
  if (hit && Date.now() - hit.at < SLUG_TTL_MS) return hit.id;
  const id = await systemFindChurchIdBySlug(slug);
  if (slugCache.size > 1000) slugCache.clear();
  slugCache.set(slug, { id, at: Date.now() });
  return id;
}

export async function hostChurchFor(host: string | null): Promise<HostChurch> {
  const info = classifyHost(host);
  switch (info.kind) {
    case 'apex':
    case 'www':
      return { kind: 'apex', host: host! };
    case 'invalid':
      return { kind: 'not_found', host: host! };
    case 'church': {
      const churchId = await churchIdForSlug(info.slug);
      return churchId ? { kind: 'church', churchId, slug: info.slug, host: host! } : { kind: 'not_found', host: host! };
    }
    default:
      return { kind: 'any', host };
  }
}

/** The church this request's host names (see HostChurch). */
export async function resolveHostChurch(): Promise<HostChurch> {
  return hostChurchFor(await readRequestHost());
}
