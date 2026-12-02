import sharp from 'sharp';

/**
 * Church logo uploads (Settings → Church → Branding), validated on the
 * server whatever the browser claims:
 *   - at most 2 MB
 *   - PNG, JPEG or WebP by their file signature (not the name or the
 *     declared type), or SVG
 *   - SVG is never stored or served as SVG. One with scripts, event
 *     handlers, embedded HTML or references to other files is rejected;
 *     any other is rasterized to PNG, so no SVG ever reaches a browser
 *   - every logo is decoded and re-encoded as a PNG (at most 1024 px),
 *     which proves it is a real image and drops metadata (EXIF, GPS)
 */

export const MAX_LOGO_BYTES = 2 * 1024 * 1024;
export const LOGO_MAX_PX = 1024;

export type LogoKind = 'png' | 'jpeg' | 'webp' | 'svg';
export type LogoRejection = 'too_large' | 'unsupported_type' | 'invalid_image' | 'unsafe_svg';

const startsWith = (b: Uint8Array, sig: number[], at = 0) => sig.every((v, i) => b[at + i] === v);

/** The image kind by its first bytes, or null. */
export function sniffLogo(bytes: Uint8Array): LogoKind | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return 'webp';
  const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.slice(0, 1024)).replace(/^﻿/, '').trimStart();
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head)) return 'svg';
  return null;
}

/**
 * True when an SVG has nothing that could run or fetch: no scripts, event
 * handlers, embedded HTML, entities, stylesheets, or links other than to
 * its own fragments (#id) and inline raster images.
 */
export function svgIsSafe(svg: string): boolean {
  const s = svg.toLowerCase();
  if (/<script|<foreignobject|<iframe|<embed|<object|<!entity|<\?xml-stylesheet|@import|javascript:|vbscript:/.test(s)) return false;
  if (/\son[a-z]+\s*=/.test(s)) return false;
  // href / xlink:href / src: only "#fragment" or an inline PNG/JPEG/GIF/WebP.
  const refs = s.matchAll(/(?:href|src)\s*=\s*(["'])(.*?)\1/g);
  for (const [, , value] of refs) {
    const v = value.trim();
    if (v.startsWith('#')) continue;
    if (/^data:image\/(png|jpe?g|gif|webp);base64,/.test(v)) continue;
    return false;
  }
  // url(...) in styles: fragments only.
  for (const [, value] of s.matchAll(/url\(\s*["']?([^"')]*)/g)) {
    if (!value.trim().startsWith('#')) return false;
  }
  return true;
}

export type LogoResult = { ok: true; png: Buffer; kind: LogoKind } | { ok: false; reason: LogoRejection };

/** Validates an upload and turns it into the PNG that is stored. */
export async function processLogo(bytes: Uint8Array): Promise<LogoResult> {
  if (bytes.byteLength > MAX_LOGO_BYTES) return { ok: false, reason: 'too_large' };
  const kind = sniffLogo(bytes);
  if (!kind) return { ok: false, reason: 'unsupported_type' };
  if (kind === 'svg' && !svgIsSafe(new TextDecoder().decode(bytes))) return { ok: false, reason: 'unsafe_svg' };
  try {
    const png = await sharp(Buffer.from(bytes), {
      // Vectors render crisply at the size we keep; rasters are read as they are.
      ...(kind === 'svg' ? { density: 300 } : {}),
      limitInputPixels: 40_000_000,
      failOn: 'error',
    })
      .rotate() // honour EXIF orientation before it is stripped
      .resize(LOGO_MAX_PX, LOGO_MAX_PX, { fit: 'inside', withoutEnlargement: kind !== 'svg' })
      .png()
      .toBuffer();
    return { ok: true, png, kind };
  } catch {
    return { ok: false, reason: 'invalid_image' };
  }
}

/** Only logos in our own Vercel Blob store are fetched (icons) or deleted. */
export function isOurBlobUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname.endsWith('.public.blob.vercel-storage.com');
  } catch {
    return false;
  }
}
