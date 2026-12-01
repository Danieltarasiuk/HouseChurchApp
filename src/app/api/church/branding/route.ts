import { NextResponse } from 'next/server';
import { sql, currentChurchId } from '@/lib/db';
import { requireViewer } from '@/lib/authz';
import { inChurch } from '@/lib/churchRoute';
import { brandTheme, normalizeHex } from '@/lib/brandTheme';

/**
 * The current church's colors (Settings → Church → Branding).
 *
 *   PUT { primary_color, accent_color } -> { church, warnings }   admins
 *
 * Each is '#RRGGBB', or null/'' for the Good Servant default. Text on the
 * colors is derived to meet WCAG AA (src/lib/brandTheme.ts); `warnings`
 * names the automatic adjustments the page explains.
 */
async function handlePUT(request: Request) {
  const { error } = await requireViewer({ roles: ['admin'] });
  if (error) return error;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const fails: { field: string; reason: string }[] = [];
  const color = (field: 'primary_color' | 'accent_color') => {
    const v = body[field];
    if (v == null || v === '') return null;
    const hex = normalizeHex(v);
    if (!hex) fails.push({ field, reason: 'invalid_color' });
    return hex;
  };
  const primary = color('primary_color');
  const accent = color('accent_color');
  if (fails.length > 0) {
    return NextResponse.json({ error: 'Invalid colors', reason: 'invalid', fields: fails }, { status: 400 });
  }

  // churches has no row-level security, so the statement names the church.
  const [church] = await sql(
    `UPDATE churches SET primary_color = $2, accent_color = $3, updated_at = now()
     WHERE id = $1
     RETURNING primary_color, accent_color, logo_url`,
    [currentChurchId(), primary, accent]
  );
  return NextResponse.json({ church, warnings: primary || accent ? brandTheme(primary, accent).warnings : [] });
}

export const PUT = inChurch(handlePUT);
