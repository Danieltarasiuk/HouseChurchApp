-- 005_profile_edits.down.sql
-- Reverses 005. Drops the profile change log and members.nickname (their
-- contents are lost; nicknames come back from Planning Center on the next
-- sync after 005 is applied again).

BEGIN;

DROP TABLE member_changes;
ALTER TABLE members DROP COLUMN nickname;

COMMIT;
