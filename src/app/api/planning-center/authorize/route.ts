import { NextResponse } from 'next/server';
import { requireViewer } from '@/lib/authz';
import { currentChurchId } from '@/lib/db';
import {
  newPcoState, pcoCallbackBase, pcoStateCookieOptions, signPcoState, PCO_CALLBACK_PATH, PCO_STATE_COOKIE,
} from '@/lib/pcoOAuthState';
import { inChurch } from '@/lib/churchRoute';
import { readRequestHost } from '@/lib/hostChurch';

async function handleGET(request: Request) {
  const { viewer, error: authError } = await requireViewer();
  if (authError) return authError;

  if (viewer.role !== 'admin') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const clientId = process.env.PCO_APP_ID;
  if (!clientId) {
    return NextResponse.json({ error: 'PCO_APP_ID not configured' }, { status: 500 });
  }

  // The address the admin is on (their church's), to return to afterwards.
  const requestUrl = new URL(request.url);
  const host = (await readRequestHost()) ?? requestUrl.host;
  const here = `${requestUrl.protocol}//${host}`;
  const base = pcoCallbackBase(here);

  // One nonce per request: in the cookie and inside the signed state.
  const nonce = newPcoState();
  const state = signPcoState({ n: nonce, c: currentChurchId(), u: viewer.userId, r: here });

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: `${base}${PCO_CALLBACK_PATH}`,
    response_type: 'code',
    scope: 'people check_ins',
    state,
  });

  const response = NextResponse.redirect(
    `https://api.planningcenteronline.com/oauth/authorize?${params.toString()}`
  );
  response.cookies.set(PCO_STATE_COOKIE, nonce, pcoStateCookieOptions(base));
  return response;
}

export const GET = inChurch(handleGET);
