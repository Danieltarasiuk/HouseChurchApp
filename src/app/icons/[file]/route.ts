import { NextResponse } from 'next/server';
import { isIconFile, renderIcon } from '@/lib/appIcons';
import { hostBranding } from '@/lib/hostBranding';

/**
 * App icons for this host's church, generated from its logo and primary
 * color: /icons/icon-192.png, icon-512.png, maskable-512.png,
 * apple-touch-icon.png. Their URLs carry ?v=<branding version>, so they can
 * be cached for a long time.
 */
export const dynamic = 'force-dynamic';

export async function GET(_request: Request, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  if (!isIconFile(file)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const png = await renderIcon(file, await hostBranding());
  return new NextResponse(new Uint8Array(png), {
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=86400, s-maxage=86400',
    },
  });
}
