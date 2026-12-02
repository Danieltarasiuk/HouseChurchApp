import { cache } from 'react';
import { cookies } from 'next/headers';
import { unstable_rethrow } from 'next/navigation';
import type { ChurchSettings } from '@/lib/db';
import type { ChurchOption } from '@/context/ChurchContext';
import { auth } from '@/lib/auth';
import { resolveChurchForUser, resolveSignupChurch } from '@/lib/currentChurch';
import { resolveHostChurch, type HostChurch } from '@/lib/hostChurch';
import { apexOrigin, churchOrigin } from '@/lib/hosts';
import { systemGetChurch, systemListChurches, systemListMemberships } from '@/lib/system';
export { brandVersion } from '@/lib/brandTheme';

/**
 * What a page request shows, decided once per request (the layout, its
 * metadata and viewport share it). System queries only: nothing
 * church-owned is read here.
 *   apex       goodservant.app: the landing page, no church
 *   not_found  an address no church has
 *   no_access  a church the signed-in user is not in (no data, just its name)
 *   pending    a church where the signed-in user's membership awaits approval
 *   declined   a church that declined the signed-in user's request to join
 *   church     the church this page is for (signed in: the current church;
 *              signed out: the one being signed in or up to), and the
 *              churches the switcher offers
 */
export type PageChurch =
  | { mode: 'apex'; host: string | null; apex: string | null }
  | { mode: 'not_found'; host: string | null; apex: string | null }
  | { mode: 'no_access'; host: string | null; apex: string | null; church: ChurchSettings }
  | { mode: 'pending'; host: string | null; apex: string | null; church: ChurchSettings }
  | { mode: 'declined'; host: string | null; apex: string | null; church: ChurchSettings }
  | { mode: 'church'; host: string | null; apex: string | null; church: ChurchSettings | null; options: ChurchOption[]; canSwitch: boolean };

const hrefFor = (slug: string, host: string | null) => {
  const origin = churchOrigin(slug, host);
  return origin ? `${origin}/dashboard` : null;
};

export const pageChurch = cache(async (): Promise<PageChurch> => {
  // Per request (cookies, session, host): never prerendered.
  await cookies();
  let hostChurch: HostChurch | null = null;
  try {
    hostChurch = await resolveHostChurch();
    const host = hostChurch.host;
    const apex = apexOrigin(host);
    if (hostChurch.kind === 'apex') return { mode: 'apex', host, apex };
    if (hostChurch.kind === 'not_found') return { mode: 'not_found', host, apex };

    const session = await auth();
    const userId = session?.user?.id;
    if (!userId) {
      const churchId = await resolveSignupChurch();
      const church = churchId ? await systemGetChurch(churchId) : null;
      return { mode: 'church', host, apex, church, options: [], canSwitch: false };
    }

    const resolved = await resolveChurchForUser(userId);
    if (!resolved) {
      if (hostChurch.kind === 'church') {
        const church = await systemGetChurch(hostChurch.churchId);
        if (church) return { mode: 'no_access', host, apex, church };
      }
      return { mode: 'church', host, apex, church: null, options: [], canSwitch: false };
    }

    // Waiting for this church's approval (perhaps active elsewhere): the
    // waiting screen, whatever the path.
    if (resolved.status === 'pending' || resolved.status === 'declined') {
      const church = await systemGetChurch(resolved.churchId);
      if (church) return { mode: resolved.status, host, apex, church };
    }

    let options: ChurchOption[];
    let canSwitch: boolean;
    if (resolved.isPlatformAdmin) {
      options = (await systemListChurches()).map((c) => ({ id: c.id, name: c.name, href: hrefFor(c.slug, host) }));
      canSwitch = true;
    } else {
      options = (await systemListMemberships(userId)).map((m) => ({ id: m.churchId, name: m.name, href: hrefFor(m.slug, host) }));
      canSwitch = options.length > 1;
    }
    const church = await systemGetChurch(resolved.churchId);
    return { mode: 'church', host, apex, church, options, canSwitch };
  } catch (error) {
    unstable_rethrow(error); // Next's own control flow (dynamic rendering, redirects)
    console.error('Could not resolve the church for this page:', error);
    const host = hostChurch?.host ?? null;
    return { mode: 'church', host, apex: apexOrigin(host), church: null, options: [], canSwitch: false };
  }
});
