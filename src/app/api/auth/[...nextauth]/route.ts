import type { NextRequest } from 'next/server';
import { handlers } from '@/lib/auth';
import { legacyCookieDeletions } from '@/lib/auth.config';

export const { GET } = handlers;

/**
 * Auth.js's POST actions. Signing out also deletes this host's leftover
 * default-named Auth.js cookies from before central sign-in (see
 * auth.config.ts), so they do not linger. (The middleware deletes them on
 * page loads too, which covers goodservant.app after a sign-out elsewhere
 * sends the browser there.)
 */
export async function POST(request: NextRequest) {
  const res = await handlers.POST(request);
  if (!request.nextUrl.pathname.endsWith('/signout')) return res;
  const deletions = legacyCookieDeletions(request.cookies.getAll().map((c) => c.name));
  if (deletions.length === 0) return res;
  const out = new Response(res.body, res);
  for (const c of deletions) out.headers.append('set-cookie', c);
  return out;
}
