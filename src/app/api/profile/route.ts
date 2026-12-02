import { NextResponse } from 'next/server';
import { requireViewer } from '@/lib/authz';
import { inChurch } from '@/lib/churchRoute';
import { getMemberProfile, saveMemberProfile } from '@/lib/memberProfile';

/**
 * My profile: the signed-in viewer's own member record.
 *
 *   GET -> { profile }
 *   PUT { first_name, last_name, nickname, email, phone, street, unit, city,
 *         state, zip, birthday } -> { profile, pushedToPco }
 *
 * See src/lib/memberProfile.ts (Planning Center first for linked members).
 * 404 no_member when the account is not linked to a member here.
 */
async function handleGET() {
  const { viewer, error } = await requireViewer();
  if (error) return error;
  if (!viewer.memberId) return NextResponse.json({ error: 'No member record', reason: 'no_member' }, { status: 404 });
  return NextResponse.json({ profile: await getMemberProfile(viewer.memberId) });
}

async function handlePUT(request: Request) {
  const { viewer, error } = await requireViewer();
  if (error) return error;
  if (!viewer.memberId) return NextResponse.json({ error: 'No member record', reason: 'no_member' }, { status: 404 });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }
  const result = await saveMemberProfile(viewer.memberId, body, viewer.userId);
  if (!result.ok) return NextResponse.json({ error: 'Profile not saved', ...result }, { status: result.status });
  return NextResponse.json({ profile: result.profile, pushedToPco: result.pushedToPco });
}

export const GET = inChurch(handleGET);
export const PUT = inChurch(handlePUT);
