import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { sql, withChurch } from '@/lib/db';
import { requireViewer } from '@/lib/authz';
import { auth } from '@/lib/auth';
import {
  pcoCallbackBase, pcoStateCookieOptions, pcoStateMatches, verifyPcoState, PCO_CALLBACK_PATH, PCO_STATE_COOKIE,
} from '@/lib/pcoOAuthState';
import { parseTokenResponse, PCO_USER_AGENT } from '@/lib/pco';
import { isAllowedRedirectUrl } from '@/lib/hosts';

/**
 * Planning Center's redirect after an admin connects (see pcoOAuthState.ts).
 * Runs on the auth host (goodservant.app), so not inside inChurch(): the
 * church comes from the signed state, and the user must be an admin there.
 */
export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const payload = verifyPcoState(searchParams.get('state'));

  // Back to the church's Settings: the signed return address if it is one of
  // ours (or this same host), else this host's Settings.
  const dev = process.env.NODE_ENV !== 'production';
  const back = payload && (payload.r === origin || isAllowedRedirectUrl(payload.r, { dev })) ? payload.r : origin;
  const toSettings = (param: string, value: string) => {
    const url = new URL('/settings', back);
    url.searchParams.set(param, value);
    return NextResponse.redirect(url);
  };

  // CSRF: the state is signed by us, unexpired, and its nonce matches the
  // cookie /authorize gave this browser. The cookie is single-use, so it is
  // cleared whatever the outcome (same domain and path it was set with).
  const cookieStore = await cookies();
  const storedNonce = cookieStore.get(PCO_STATE_COOKIE)?.value;
  const { domain, path } = pcoStateCookieOptions(pcoCallbackBase(origin));
  cookieStore.delete({ name: PCO_STATE_COOKIE, path, ...(domain ? { domain } : {}) });
  if (!payload || !pcoStateMatches(payload.n, storedNonce)) return toSettings('pco_error', 'state_mismatch');

  // The same admin who started it, still signed in.
  const session = await auth();
  if (!session?.user?.id || session.user.id !== payload.u) return toSettings('pco_error', 'state_mismatch');

  const error = searchParams.get('error');
  const code = searchParams.get('code');
  if (error || !code) return toSettings('pco_error', error || 'no_code');

  return withChurch(payload.c, async () => {
    // Admins of that church only; the token is stored for it.
    const { viewer, error: authError } = await requireViewer({ roles: ['admin'] });
    if (authError) return toSettings('pco_error', 'forbidden');

    const redirectUri = `${pcoCallbackBase(origin)}${PCO_CALLBACK_PATH}`;
    try {
      const tokenRes = await fetch('https://api.planningcenteronline.com/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': PCO_USER_AGENT },
        body: JSON.stringify({
          grant_type: 'authorization_code',
          code,
          client_id: process.env.PCO_APP_ID!,
          client_secret: process.env.PCO_SECRET!,
          redirect_uri: redirectUri,
        }),
      });

      if (!tokenRes.ok) {
        console.error('PCO token exchange failed:', await tokenRes.text());
        return toSettings('pco_error', 'token_failed');
      }

      const parsed = parseTokenResponse(await tokenRes.json());
      if (!parsed.ok) {
        // Never store a missing token; keep whatever connection already exists.
        console.error('PCO token exchange returned no access_token or refresh_token');
        return toSettings('pco_error', 'token_failed');
      }

      await sql(
        `INSERT INTO pco_tokens (church_id, user_id, access_token, refresh_token, expires_at)
         VALUES ($5, $1, $2, $3, NOW() + make_interval(secs => $4))
         ON CONFLICT (church_id, user_id) DO UPDATE
         SET access_token = $2, refresh_token = $3, expires_at = NOW() + make_interval(secs => $4)`,
        [viewer.userId, parsed.accessToken, parsed.refreshToken, parsed.expiresIn, payload.c]
      );
      return toSettings('pco_connected', 'true');
    } catch (err) {
      console.error('PCO callback error:', err);
      return toSettings('pco_error', 'server_error');
    }
  }, { userId: session.user.id });
}
