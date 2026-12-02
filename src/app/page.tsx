import { redirect } from 'next/navigation';
import { auth } from '@/lib/auth';
import { pageChurch } from '@/lib/pageChurch';
import { churchOrigin } from '@/lib/hosts';
import { systemListChurches, systemListMemberships, systemUserAccess } from '@/lib/system';
import { Landing, type LandingChurch } from '@/components/Landing';

/**
 * goodservant.app: the public landing page and, once signed in, the way to
 * one's church: one active membership goes straight there, several get a
 * picker, none get a friendly "not part of a church yet" page. Only church
 * names and addresses are read here, never church data.
 *
 * On a church's own address, / is its dashboard.
 */
export default async function Home() {
  const page = await pageChurch();
  if (page.mode !== 'apex') redirect('/dashboard');

  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return <Landing signedIn={null} churches={[]} pending={[]} />;

  const href = (slug: string) => {
    const origin = churchOrigin(slug, page.host);
    return origin ? `${origin}/dashboard` : '/dashboard';
  };
  const access = await systemUserAccess(userId);
  const memberships = await systemListMemberships(userId);
  const active = memberships.filter((m) => m.status === 'active');
  const pending: LandingChurch[] = memberships
    .filter((m) => m.status === 'pending')
    .map((m) => ({ id: m.churchId, name: m.name, href: href(m.slug) }));

  let churches: LandingChurch[];
  if (access?.isPlatformAdmin) {
    churches = (await systemListChurches()).map((c) => ({ id: c.id, name: c.name, href: href(c.slug) }));
  } else {
    if (active.length === 1) redirect(href(active[0].slug));
    churches = active.map((m) => ({ id: m.churchId, name: m.name, href: href(m.slug) }));
  }

  const user = session.user!;
  return (
    <Landing
      signedIn={{ name: user.name ?? '', email: user.email ?? '', isPlatformAdmin: !!access?.isPlatformAdmin }}
      churches={churches}
      pending={pending}
    />
  );
}
