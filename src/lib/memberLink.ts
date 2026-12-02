import { sql, withChurch, currentChurchId } from './db';
import { systemGoogleAccount } from './system';
import { resolveSignupChurch } from './currentChurch';

/**
 * Gives a user a members row so they show up in Members, Attendance and
 * Pastoral Care (linkOrCreateMember, used by the one-off backfill script),
 * and the Google sign-in path (googleSignIn, linkAndActivate).
 *
 * Prefers linking an existing, unlinked member with the same email
 * (typically PCO-imported) over creating a duplicate. If that email's member
 * is already linked to someone else, does nothing rather than create a
 * confusing duplicate.
 */

/** Split a display name into first/last, falling back to the email local part. */
export function splitName(name: string | null | undefined, email: string): { first: string; last: string } {
  const clean = (name || '').trim().replace(/\s+/g, ' ');
  if (!clean) return { first: email.split('@')[0], last: '' };
  const parts = clean.split(' ');
  if (parts.length === 1) return { first: parts[0], last: '' };
  return { first: parts[0], last: parts.slice(1).join(' ') };
}

export type LinkOutcome = 'linked' | 'created' | 'email_taken' | 'failed';

/**
 * The database side of a Google sign-in, in the church being signed in to
 * (the subdomain's, or on goodservant.app the church the sign-in returns to).
 *
 * The first sign-in there creates a membership (and the account, if new):
 *   - ACTIVE, linked to that church's existing, unlinked, active member with
 *     the same email (typically synced from Planning Center), when exactly
 *     one has it. Safe because Google has verified the address, and the
 *     church itself recorded it.
 *   - PENDING otherwise, exactly like an email/password sign-up: the waiting
 *     screen and no church data until an admin approves and links it.
 * An existing membership signs in as it is (active stays active, pending
 * stays pending). With no church, only the account is found or created.
 */
export async function googleSignIn(email: string, name: string | null | undefined): Promise<{ id: string }> {
  const normalized = email.toLowerCase().trim();
  // Null on goodservant.app with no church to return to: the account only.
  const churchId = await resolveSignupChurch();
  // name is NOT NULL, so fall back to the email local part.
  const account = await systemGoogleAccount(normalized, name?.trim() || normalized.split('@')[0], churchId);
  if (churchId && account.membershipCreated) {
    await withChurch(churchId, () => linkAndActivate(account.userId, normalized), { separate: true });
  }
  return { id: account.userId };
}

/**
 * Runs in the church just joined: links the account to the one unlinked,
 * active member with this email and activates the (pending) membership, in
 * one statement, so the account is never active without its member. No such
 * member, or more than one (a shared family email: an admin picks the right
 * person): nothing changes and the membership stays pending. Never throws: a
 * failure leaves it pending, the safe side.
 */
export async function linkAndActivate(userId: string, email: string): Promise<'linked' | 'pending'> {
  try {
    const rows = await sql(
      `WITH candidates AS (
         SELECT id FROM members
         WHERE LOWER(email) = $2 AND user_id IS NULL AND is_active = true
       ), target AS (
         -- Exactly one: a shared (family) email is for an admin to resolve.
         SELECT id FROM candidates WHERE (SELECT count(*) FROM candidates) = 1
       ), linked AS (
         UPDATE members SET user_id = $1::uuid
         WHERE id = (SELECT id FROM target) AND user_id IS NULL
           AND EXISTS (SELECT 1 FROM church_memberships
                        WHERE user_id = $1::uuid AND church_id = $3 AND status = 'pending')
         RETURNING id
       ), activated AS (
         UPDATE church_memberships SET status = 'active'
         WHERE user_id = $1::uuid AND church_id = $3 AND status = 'pending' AND EXISTS (SELECT 1 FROM linked)
         RETURNING user_id
       )
       SELECT (SELECT id FROM linked) AS member_id, (SELECT user_id FROM activated) AS user_id`,
      [userId, email, currentChurchId()]
    );
    return rows[0]?.member_id && rows[0]?.user_id ? 'linked' : 'pending';
  } catch (error) {
    console.error('Google sign-in: linking failed, membership left pending, for user', userId, error);
    return 'pending';
  }
}

/**
 * Runs in the current church (members are per church). Never throws: a
 * failure here must not block sign-in or approval, since the account is
 * already committed and auth does not depend on members.
 */
export async function linkOrCreateMember(
  userId: string,
  email: string,
  name: string | null | undefined
): Promise<LinkOutcome> {
  const normalized = email.toLowerCase().trim();
  try {
    const linked = await sql(
      `UPDATE members SET user_id = $1
       WHERE id = (
         SELECT id FROM members
         WHERE LOWER(email) = $2 AND user_id IS NULL
         ORDER BY joined_at NULLS LAST
         LIMIT 1
       )
       RETURNING id`,
      [userId, normalized]
    );
    if (linked.length > 0) return 'linked';

    const taken = await sql('SELECT id FROM members WHERE LOWER(email) = $1 LIMIT 1', [normalized]);
    if (taken.length > 0) return 'email_taken';

    const { first, last } = splitName(name, normalized);
    await sql(
      `INSERT INTO members (church_id, user_id, first_name, last_name, email, group_id, is_active)
       VALUES ($5, $1, $2, $3, $4, NULL, true)`,
      [userId, first, last, normalized, currentChurchId()]
    );
    return 'created';
  } catch (error) {
    console.error('Member link/create failed for user', userId, error);
    return 'failed';
  }
}
