import { NextResponse } from 'next/server';
import { sql } from '@/lib/db';
import { requireViewer } from '@/lib/authz';
import { inChurch } from '@/lib/churchRoute';

/**
 * The profile change log (Settings → Profile changes), newest first: who
 * changed which field of which member, old and new value, when, and whether
 * it went to Planning Center. Admins of this church only (row-level security
 * keeps it to this church).
 *
 *   GET -> { changes: [...] }   the latest 200
 */
async function handleGET() {
  const { error } = await requireViewer({ roles: ['admin'] });
  if (error) return error;
  const changes = await sql(
    `SELECT c.id, c.created_at, c.field, c.old_value, c.new_value, c.pushed_to_pco,
            trim(coalesce(m.first_name, '') || ' ' || coalesce(m.last_name, '')) AS member_name,
            m.id AS member_id, u.name AS changed_by_name
     FROM member_changes c
     JOIN members m ON m.id = c.member_id
     LEFT JOIN users u ON u.id = c.changed_by
     ORDER BY c.created_at DESC, c.id
     LIMIT 200`
  );
  return NextResponse.json({ changes });
}

export const GET = inChurch(handleGET);
