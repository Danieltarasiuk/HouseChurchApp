import { NextResponse } from 'next/server';
import { requireViewer } from '@/lib/authz';
import { inChurch } from '@/lib/churchRoute';
import { canEditMember, getMemberProfile, saveMemberProfile } from '@/lib/memberProfile';

/**
 * One member's editable profile, for the member themselves, admins, and the
 * pastor of the member's group (canEditMember). The same form as My profile;
 * the member page does not show it yet.
 *
 *   GET -> { profile }      PUT {...fields} -> { profile, pushedToPco }
 */
type Ctx = { params: Promise<{ id: string }> };

async function handleGET(_request: Request, { params }: Ctx) {
  const { viewer, error } = await requireViewer();
  if (error) return error;
  const { id } = await params;
  if (!(await canEditMember(viewer, id))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const profile = await getMemberProfile(id);
  if (!profile) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  return NextResponse.json({ profile });
}

async function handlePUT(request: Request, { params }: Ctx) {
  const { viewer, error } = await requireViewer();
  if (error) return error;
  const { id } = await params;
  if (!(await canEditMember(viewer, id))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }
  const result = await saveMemberProfile(id, body, viewer.userId);
  if (!result.ok) return NextResponse.json({ error: 'Profile not saved', ...result }, { status: result.status });
  return NextResponse.json({ profile: result.profile, pushedToPco: result.pushedToPco });
}

export const GET = inChurch(handleGET);
export const PUT = inChurch(handlePUT);
