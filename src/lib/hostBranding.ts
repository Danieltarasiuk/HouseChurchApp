import { hostChurchFor, readRequestHost } from '@/lib/hostChurch';
import { systemGetChurch } from '@/lib/system';
import type { ChurchSettings } from '@/lib/db';

/**
 * The church whose branding this host wears (manifest, icons): by address
 * only, no session (browsers fetch manifests and icons without cookies).
 * Null: Good Servant's own.
 */
export async function hostBranding(): Promise<ChurchSettings | null> {
  const host = await hostChurchFor(await readRequestHost());
  return host.kind === 'church' ? systemGetChurch(host.churchId) : null;
}
