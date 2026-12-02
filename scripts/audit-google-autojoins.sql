-- READ ONLY. Google accounts that are ACTIVE members of a church, and whether
-- the church already knew them. Until PR 1.2, a first Google sign-in made the
-- account an active member of the church being signed in to (in production,
-- CityChurch) and, when no member had that email, created a member for it.
-- The fix (PR 1.2) only changes new sign-ins; these memberships stay active
-- until an admin acts.
--
--   known_to_church = false   the member was created by the sign-in itself
--                             (no Planning Center id, created when or after
--                             the account was): an auto-join to review.
--   no_member                 active with no member row in that church.
--
-- Run in the Neon SQL editor on the PRODUCTION branch as the owner role
-- (row-level security does not apply to the table owner). Changes nothing.

BEGIN TRANSACTION READ ONLY;

SELECT
  c.slug                                                       AS church,
  u.created_at                                                 AS account_created_utc,
  cm.created_at                                                AS membership_created_utc,
  u.email,
  u.name,
  cm.role,
  m.id                                                         AS member_id,
  m.pco_id IS NOT NULL                                         AS member_from_pco,
  m.joined_at                                                  AS member_created_utc,
  (m.id IS NULL)                                               AS no_member,
  (m.pco_id IS NOT NULL OR m.joined_at < u.created_at - INTERVAL '1 minute') AS known_to_church
FROM users u
JOIN church_memberships cm ON cm.user_id = u.id AND cm.status = 'active'
JOIN churches c ON c.id = cm.church_id
LEFT JOIN members m ON m.user_id = u.id AND m.church_id = cm.church_id
WHERE u.password_hash IS NULL          -- Google sign-ups
  AND u.is_platform_admin = false
ORDER BY known_to_church NULLS FIRST, no_member DESC, u.created_at;

ROLLBACK;
