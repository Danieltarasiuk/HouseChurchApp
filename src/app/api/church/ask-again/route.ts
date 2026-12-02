import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { resolveChurchForUser } from '@/lib/currentChurch';
import { systemAskAgain } from '@/lib/system';

/**
 * "Ask to join again", from the "your request wasn't approved" screen.
 *
 *   POST -> { status: 'pending' }
 *
 * The church is this request's (by address); only a declined membership
 * there goes back to the waiting list. Anything else: 409.
 */
export async function POST() {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const church = await resolveChurchForUser(userId);
  if (!church || church.status !== 'declined' || !(await systemAskAgain(userId, church.churchId))) {
    return NextResponse.json({ error: 'Nothing to ask again', reason: 'not_declined' }, { status: 409 });
  }
  return NextResponse.json({ status: 'pending' });
}
