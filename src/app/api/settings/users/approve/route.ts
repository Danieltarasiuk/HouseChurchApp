import { NextResponse } from 'next/server';
import { sql, currentChurchId } from '@/lib/db';
import { requireViewer } from '@/lib/authz';
import { splitName } from '@/lib/memberLink';
import { inChurch } from '@/lib/churchRoute';
import { getPcoConnection, getValidPcoToken } from '@/lib/pco';
import { createPcoPerson, findPcoPeopleByEmail, PcoWriteError } from '@/lib/pcoPeople';

/**
 * Approve a pending request to join and link it to a member.
 *
 *   POST { userId, memberId }   link to that existing, unlinked member
 *   POST { userId, create: true } create a new member from the account
 *
 * Creating, when the church is connected to Planning Center: the person is
 * created there too (name, and the email they signed in with as primary),
 * and the new member is linked to them by pco_id, so the sync keeps them.
 * First PCO is searched for that email; a match answers 409 pco_match with
 * the people found, and the admin chooses:
 *   { ..., create: true, pcoPersonId }  link to that person in PCO
 *   { ..., create: true, pco: 'create' } create anyway
 *   { ..., create: true, pco: 'skip' }   app only (no PCO record)
 * If PCO refuses or is unavailable (502 pco_failed / pco_unavailable, 409
 * pco_needs_reconnect), nothing is approved; the admin retries or picks
 * 'skip'. Churches without a PCO connection: unchanged, app only.
 *
 * Admins only, for an account pending in THIS church (church_memberships).
 * Linking and activation happen in one statement, so an account is never
 * active without its member, and a member already linked to someone else (or
 * a user who is not pending here) changes nothing. The member must be in this
 * church (row-level security hides every other).
 */
async function handlePOST(request: Request) {
  const { viewer, error } = await requireViewer({ roles: ['admin'] });
  if (error) return error;

  let body: { userId?: unknown; memberId?: unknown; create?: unknown; pco?: unknown; pcoPersonId?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }
  const userId = typeof body.userId === 'string' ? body.userId : '';
  const memberId = typeof body.memberId === 'string' ? body.memberId : '';
  const create = body.create === true;
  if (!userId || (!memberId && !create) || (memberId && create)) {
    return NextResponse.json({ error: 'Give userId and either memberId or create: true' }, { status: 400 });
  }

  const churchId = currentChurchId();
  const users = await sql(
    `SELECT u.id, u.name, u.email FROM users u
     JOIN church_memberships cm ON cm.user_id = u.id AND cm.church_id = $2 AND cm.status = 'pending'
     WHERE u.id::text = $1`,
    [userId, churchId]
  );
  if (users.length === 0) {
    return NextResponse.json({ error: 'No pending account with that id', reason: 'not_pending' }, { status: 409 });
  }

  let rows;
  if (memberId) {
    rows = await sql(
      `WITH linked AS (
         UPDATE members SET user_id = $1::uuid
         WHERE id::text = $2 AND user_id IS NULL AND is_active = true
           AND EXISTS (SELECT 1 FROM church_memberships
                        WHERE user_id = $1::uuid AND church_id = $3 AND status = 'pending')
         RETURNING id
       ), activated AS (
         UPDATE church_memberships SET status = 'active'
         WHERE user_id = $1::uuid AND church_id = $3 AND status = 'pending' AND EXISTS (SELECT 1 FROM linked)
         RETURNING user_id AS id
       )
       SELECT (SELECT id FROM linked) AS member_id, (SELECT id FROM activated) AS user_id`,
      [userId, memberId, churchId]
    );
  } else {
    const email = String(users[0].email).toLowerCase();
    const { first, last } = splitName(users[0].name, email);
    const pcoChoice = body.pco === 'create' || body.pco === 'skip' ? body.pco : 'auto';
    const pcoPersonId = typeof body.pcoPersonId === 'string' && body.pcoPersonId ? body.pcoPersonId : null;

    // The Planning Center person this member will be linked to, if any.
    let pcoId: string | null = null;
    const connection = await getPcoConnection();
    if (connection.state === 'needs_reconnect' && pcoChoice !== 'skip') {
      return NextResponse.json({ error: 'Planning Center needs reconnecting', reason: 'pco_needs_reconnect' }, { status: 409 });
    }
    if (connection.state === 'connected' && pcoChoice !== 'skip') {
      if (pcoPersonId) {
        const [existing] = await sql('SELECT id FROM members WHERE pco_id = $1', [pcoPersonId]);
        if (existing) {
          return NextResponse.json({ error: 'That Planning Center person is already a member here', reason: 'pco_member_exists', memberId: existing.id }, { status: 409 });
        }
        pcoId = pcoPersonId;
      } else {
        const token = await getValidPcoToken(connection.userId);
        if (token.error) {
          const reason = token.error === 'invalid_credentials' ? 'pco_needs_reconnect' : 'pco_unavailable';
          return NextResponse.json({ error: 'Planning Center is not available', reason }, { status: reason === 'pco_needs_reconnect' ? 409 : 502 });
        }
        try {
          if (pcoChoice === 'auto') {
            const matches = await findPcoPeopleByEmail(token.token, email);
            if (matches.length > 0) {
              return NextResponse.json({ error: 'Already in Planning Center', reason: 'pco_match', matches }, { status: 409 });
            }
          }
          const created = await createPcoPerson(token.token, { first_name: first, last_name: last, email });
          pcoId = created.id;
          if (!created.emailSaved) console.error(`Approve: PCO person ${created.id} created for ${userId} without their email`);
        } catch (e) {
          const detail = e instanceof PcoWriteError ? e.message : 'Planning Center is unavailable.';
          console.error(`Approve: Planning Center refused (${e instanceof PcoWriteError ? e.part : 'unknown'}):`, detail);
          return NextResponse.json({ error: 'Planning Center refused', reason: 'pco_failed', detail }, { status: 502 });
        }
      }
    }

    rows = await sql(
      `WITH created AS (
         INSERT INTO members (church_id, user_id, first_name, last_name, email, group_id, is_active, pco_id)
         SELECT $4, u.id, $2, $3, LOWER(u.email), NULL, true, $5
         FROM users u
         JOIN church_memberships cm ON cm.user_id = u.id AND cm.church_id = $4 AND cm.status = 'pending'
         WHERE u.id = $1::uuid
         RETURNING id
       ), activated AS (
         UPDATE church_memberships SET status = 'active'
         WHERE user_id = $1::uuid AND church_id = $4 AND status = 'pending' AND EXISTS (SELECT 1 FROM created)
         RETURNING user_id AS id
       )
       SELECT (SELECT id FROM created) AS member_id, (SELECT id FROM activated) AS user_id`,
      [userId, first, last, churchId, pcoId]
    );
    if (pcoId && rows[0]?.member_id) console.info(`Approve: member ${rows[0].member_id} linked to PCO person ${pcoId}`);
  }

  if (!rows[0]?.member_id || !rows[0]?.user_id) {
    return NextResponse.json(
      { error: 'That member is not available to link (already linked, inactive or not found)', reason: 'member_unavailable' },
      { status: 409 }
    );
  }
  console.info(`Account ${userId} approved by ${viewer.userId}, linked to member ${rows[0].member_id}`);
  return NextResponse.json({ success: true, memberId: rows[0].member_id });
}

export const POST = inChurch(handlePOST);
