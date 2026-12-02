-- 004_declined_requests.sql
-- A church can decline a request to join it. Reverse: 004_declined_requests.down.sql.
--
-- Additive, safe for the code already live (apply BEFORE merging PR A):
--   * church_memberships.status also allows 'declined' (the live code never
--     writes it, and only ever reads 'active' / 'pending')
--   * declined_at, declined_by: when and by whom (nullable, no default)
-- A declined request is a membership row like any other, so the person keeps
-- their one account across churches and can ask again later.

BEGIN;

ALTER TABLE church_memberships DROP CONSTRAINT church_memberships_status_check;
ALTER TABLE church_memberships ADD CONSTRAINT church_memberships_status_check
  CHECK (status IN ('active', 'pending', 'declined'));

ALTER TABLE church_memberships
  ADD COLUMN declined_at TIMESTAMPTZ,
  ADD COLUMN declined_by UUID REFERENCES users(id) ON DELETE SET NULL;

COMMIT;
