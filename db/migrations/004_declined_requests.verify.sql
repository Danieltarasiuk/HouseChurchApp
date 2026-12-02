-- 004_declined_requests.verify.sql
-- Read-only check after 004. Expect: status_check allows declined = true,
-- declined_at and declined_by present = true, declined_by_fk = true.

SELECT
  (SELECT pg_get_constraintdef(oid) LIKE '%declined%' FROM pg_constraint
    WHERE conrelid = 'church_memberships'::regclass AND conname = 'church_memberships_status_check') AS status_check_allows_declined,
  (SELECT count(*) = 2 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'church_memberships'
      AND column_name IN ('declined_at', 'declined_by'))                        AS declined_columns_present,
  EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'church_memberships'::regclass
           AND contype = 'f' AND pg_get_constraintdef(oid) LIKE 'FOREIGN KEY (declined_by)%') AS declined_by_fk,
  (SELECT count(*) FROM church_memberships WHERE status = 'declined')          AS declined_rows;
