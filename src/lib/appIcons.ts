import sharp from 'sharp';
import type { ChurchSettings } from '@/lib/db';
import { brandTheme, brandVersion } from '@/lib/brandTheme';
import { brandMarkSvg } from '@/lib/brandMark';
import { isOurBlobUrl } from '@/lib/logoUpload';

/**
 * The installable app, per host: the web app manifest and its icons, from
 * the church's name, primary color and logo (Good Servant's on the apex,
 * unknown addresses, previews, or a church with none).
 */

export const ICONS = {
  'icon-192.png': { size: 192, padding: 0.12, purpose: 'any' },
  'icon-512.png': { size: 512, padding: 0.12, purpose: 'any' },
  // Maskable: launchers crop to a circle or squircle inside the middle 80%.
  'maskable-512.png': { size: 512, padding: 0.22, purpose: 'maskable' },
  // iOS fills transparency with black, so this one is opaque like the rest.
  'apple-touch-icon.png': { size: 180, padding: 0.12, purpose: 'any' },
} as const;
export type IconFile = keyof typeof ICONS;
export const isIconFile = (f: string): f is IconFile => Object.prototype.hasOwnProperty.call(ICONS, f);

type Branding = Pick<ChurchSettings, 'name' | 'logo_url' | 'primary_color' | 'accent_color'> | null;

const APP_NAME = 'Good Servant';

/** Under the icon on a home screen: the whole name if short, else its first word. */
export function shortName(name: string): string {
  const n = name.trim();
  if (n.length <= 12) return n;
  const first = n.split(/\s+/)[0];
  return first.length <= 12 ? first : n.slice(0, 12);
}

export function manifestFor(church: Branding) {
  const v = brandVersion(church ? { ...church } : null);
  const theme = brandTheme(church?.primary_color, church?.accent_color);
  const name = church?.name ?? APP_NAME;
  return {
    id: '/',
    name,
    short_name: shortName(name),
    description: church ? `${church.name} · ${APP_NAME}` : APP_NAME,
    start_url: church ? '/dashboard' : '/',
    scope: '/',
    display: 'standalone',
    background_color: '#F7F8FA',
    theme_color: theme.primary,
    icons: (Object.keys(ICONS) as IconFile[])
      .filter((f) => f !== 'apple-touch-icon.png')
      .map((f) => ({
        src: `/icons/${f}?v=${v}`,
        sizes: `${ICONS[f].size}x${ICONS[f].size}`,
        type: 'image/png',
        purpose: ICONS[f].purpose,
      })),
  };
}

async function fetchLogo(url: string | null | undefined): Promise<Buffer | null> {
  if (!isOurBlobUrl(url)) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    return Buffer.from(await res.arrayBuffer());
  } catch {
    return null;
  }
}

/** One icon: the logo (or the Good Servant mark) centred on the primary color. */
export async function renderIcon(file: IconFile, church: Branding): Promise<Buffer> {
  const { size, padding } = ICONS[file];
  const inner = Math.round(size * (1 - 2 * padding));
  const background = brandTheme(church?.primary_color, church?.accent_color).primary;

  const logo = await fetchLogo(church?.logo_url);
  let art: Buffer;
  try {
    art = await sharp(logo ?? Buffer.from(brandMarkSvg({ size: inner, background: false })))
      .resize(inner, inner, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png()
      .toBuffer();
  } catch {
    art = await sharp(Buffer.from(brandMarkSvg({ size: inner, background: false }))).resize(inner, inner).png().toBuffer();
  }

  return sharp({ create: { width: size, height: size, channels: 4, background } })
    .composite([{ input: art, gravity: 'center' }])
    .flatten({ background })
    .png()
    .toBuffer();
}
