import { NextResponse } from 'next/server';
import { requireViewer } from '@/lib/authz';
import { getPcoConnection, getValidPcoToken, runPcoSync, logSync, encodeSyncDetail, encodeFailureDetail, PCO_ERROR_MESSAGES } from '@/lib/pco';
import { inChurch } from '@/lib/churchRoute';

// Geocoding is rate limited to 1 req/sec, so cap the whole request well
// inside the platform's function timeout and let leftovers roll to the next run.
export const maxDuration = 60;
const GEOCODE_BUDGET_MS = 40_000;

async function handlePOST() {
  const { viewer, error: authError } = await requireViewer();
  if (authError) return authError;

  const userRole = viewer.role;
  if (userRole !== 'admin') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  try {
    // The same connection the weekly sync uses (and Settings shows), so any
    // admin can run it, not only the one who connected Planning Center.
    const connection = await getPcoConnection();
    const tokenResult = connection.userId ? await getValidPcoToken(connection.userId)
      : { error: connection.state === 'needs_reconnect' ? 'needs_reconnect' as const : 'not_connected' as const };
    if (tokenResult.error) {
      const message = PCO_ERROR_MESSAGES[tokenResult.error];
      await logSync('manual', false, encodeFailureDetail({ step: 'connection', code: tokenResult.error }), null);
      const status = tokenResult.error === 'pco_unavailable' ? 502 : 400;
      return NextResponse.json({ error: message, reason: tokenResult.error }, { status });
    }

    const result = await runPcoSync(tokenResult.token, {
      geocodeDeadline: Date.now() + GEOCODE_BUDGET_MS,
    });

    // A failed people step is a failed run; other step failures are warnings
    // on a successful one. Either way the per-step reasons go in the detail.
    await logSync('manual', result.status !== 'failed', encodeSyncDetail(result), result.imported);

    return NextResponse.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('PCO import error:', message, error);
    await logSync('manual', false, encodeFailureDetail({ step: 'sync', code: 'unexpected', params: { detail: message } }), null);
    return NextResponse.json({ error: 'Sync failed', reason: 'sync_failed' }, { status: 500 });
  }
}

export const POST = inChurch(handlePOST);
