import { NextResponse } from 'next/server';
import { manifestFor } from '@/lib/appIcons';
import { hostBranding } from '@/lib/hostBranding';

/** The web app manifest for this host's church (Good Servant's on the apex). */
export const dynamic = 'force-dynamic';

export async function GET() {
  const church = await hostBranding();
  return new NextResponse(JSON.stringify(manifestFor(church)), {
    headers: {
      'Content-Type': 'application/manifest+json',
      'Cache-Control': 'public, max-age=300, s-maxage=300',
    },
  });
}
