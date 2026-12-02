-- 004_declined_requests.down.sql
-- Reverses 004. Declined requests become pending again (the closest state
-- the older schema has): the admin sees them in the waiting list once more.

BEGIN;

UPDATE church_memberships SET status = 'pending' WHERE status = 'declined';

ALTER TABLE church_memberships DROP COLUMN declined_by, DROP COLUMN declined_at;

ALTER TABLE church_memberships DROP CONSTRAINT church_memberships_status_check;
ALTER TABLE church_memberships ADD CONSTRAINT church_memberships_status_check
  CHECK (status IN ('active', 'pending'));

COMMIT;
