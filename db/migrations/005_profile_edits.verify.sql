-- 005_profile_edits.verify.sql
-- Read-only check after 005. Run as the owner role. Expect every boolean
-- true and app_can_update_or_delete = false.

SELECT
  EXISTS (SELECT 1 FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'members' AND column_name = 'nickname') AS nickname_present,
  to_regclass('public.member_changes') IS NOT NULL                                         AS member_changes_present,
  (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class
    WHERE oid = 'public.member_changes'::regclass)                                          AS member_changes_rls_forced,
  EXISTS (SELECT 1 FROM pg_policies
           WHERE schemaname = 'public' AND tablename = 'member_changes' AND policyname = 'church_isolation') AS policy_present,
  has_table_privilege('kinly_app', 'public.member_changes', 'SELECT')
    AND has_table_privilege('kinly_app', 'public.member_changes', 'INSERT')                 AS app_can_read_and_add,
  has_table_privilege('kinly_app', 'public.member_changes', 'UPDATE')
    OR has_table_privilege('kinly_app', 'public.member_changes', 'DELETE')                  AS app_can_update_or_delete;
