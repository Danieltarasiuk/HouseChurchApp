-- 005_profile_edits.sql
-- Editable My profile. Reverse: 005_profile_edits.down.sql.
--
-- Additive, safe for the code already live (apply BEFORE merging PR B):
--   * members.nickname (nullable): synced from Planning Center, editable
--   * member_changes: who changed which profile field of which member, the
--     old and new value, when, and whether it was written to Planning Center
--     (whose own history shows the connecting admin as the editor). Church-
--     owned, with the same row-level security as every other church table.
--     Append-only for the app role: it may read and add, never change or
--     delete an entry.

BEGIN;

ALTER TABLE members ADD COLUMN nickname TEXT;

CREATE TABLE member_changes (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  church_id     UUID NOT NULL REFERENCES churches(id),
  member_id     UUID NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  changed_by    UUID REFERENCES users(id) ON DELETE SET NULL,
  field         TEXT NOT NULL,
  old_value     TEXT,
  new_value     TEXT,
  pushed_to_pco BOOLEAN NOT NULL DEFAULT false,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_member_changes_church_created ON member_changes (church_id, created_at DESC);
CREATE INDEX idx_member_changes_member ON member_changes (member_id);

ALTER TABLE member_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE member_changes FORCE ROW LEVEL SECURITY;
CREATE POLICY church_isolation ON member_changes
  USING (church_id = NULLIF(current_setting('app.church_id', true), '')::uuid)
  WITH CHECK (church_id = NULLIF(current_setting('app.church_id', true), '')::uuid);

-- The app role may read and append (002's default privileges would also
-- grant UPDATE and DELETE; take those back).
GRANT SELECT, INSERT ON member_changes TO kinly_app;
REVOKE UPDATE, DELETE ON member_changes FROM kinly_app;

COMMIT;
