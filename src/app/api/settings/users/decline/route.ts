import { NextResponse } from 'next/server';
import { sql, currentChurchId } from '@/lib/db';
import { requireViewer } from '@/lib/authz';
import { inChurch } from '@/lib/churchRoute';

/**
 * Decline a request to join THIS church (Settings → accounts waiting for
 * approval).
 *
 *   POST { userId } -> { success: true }    admins of this church
 *
 * Only a pending membership here changes, to 'declined' (with when and by
 * whom). The account, and its memberships in other churches, are untouched:
 * one account works across churches. The person sees "your request wasn't
 * approved" on this church's address and can ask again.
 */
async function handlePOST(request: Request) {
  const { viewer, error } = await requireViewer({ roles: ['admin'] });
  if (error) return error;

  let body: { userId?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }
  const userId = typeof body.userId === 'string' ? body.userId : '';
  if (!userId) return NextResponse.json({ error: 'Give userId' }, { status: 400 });

  // church_memberships has no row-level security: name the church explicitly.
  const rows = await sql(
    `UPDATE church_memberships SET status = 'declined', declined_at = now(), declined_by = $3
     WHERE user_id::text = $1 AND church_id = $2 AND status = 'pending'
     RETURNING user_id`,
    [userId, currentChurchId(), viewer.userId]
  );
  if (rows.length === 0) {
    return NextResponse.json({ error: 'No pending request with that id', reason: 'not_pending' }, { status: 409 });
  }
  console.info(`Request to join from ${userId} declined by ${viewer.userId}`);
  return NextResponse.json({ success: true });
}

export const POST = inChurch(handlePOST);
