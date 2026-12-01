import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { withChurch } from '@/lib/db';
import { resolveChurchForUser } from '@/lib/currentChurch';
import { resolveHostChurch } from '@/lib/hostChurch';

/**
 * Wraps an API route handler so it runs inside the signed-in user's current
 * church: one transaction with app.church_id set (row-level security), and
 * the user available to requireViewer(). Signed out: 401. Otherwise, with
 * no church to run in:
 *   404 church_not_found  the address names no church
 *   404 no_church_host    goodservant.app itself (no church data there)
 *   403 no_access         {slug}.goodservant.app for a church the user is not in
 *   403 no_church         a user who belongs to no church
 *
 *   export const GET = inChurch(async (request) => { ... });
 */
export function inChurch<A extends unknown[], R extends Response>(handler: (...args: A) => Promise<R>) {
  return async (...args: A): Promise<R | NextResponse> => {
    const session = await auth();
    const userId = session?.user?.id;
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const church = await resolveChurchForUser(userId);
    if (!church) {
      const host = await resolveHostChurch();
      if (host.kind === 'not_found') return NextResponse.json({ error: 'Church not found', reason: 'church_not_found' }, { status: 404 });
      if (host.kind === 'apex') return NextResponse.json({ error: 'No church here', reason: 'no_church_host' }, { status: 404 });
      if (host.kind === 'church') return NextResponse.json({ error: 'No access to this church', reason: 'no_access' }, { status: 403 });
      return NextResponse.json({ error: 'No church', reason: 'no_church' }, { status: 403 });
    }

    return withChurch(church.churchId, () => handler(...args), { userId });
  };
}
