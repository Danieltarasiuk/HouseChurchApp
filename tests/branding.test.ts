import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import {
  AA, brandTheme, contrast, DEFAULT_ACCENT, DEFAULT_PRIMARY, ensureContrast, normalizeHex, readableTextOn,
} from '@/lib/brandTheme';
import { isOurBlobUrl, MAX_LOGO_BYTES, processLogo, sniffLogo, svgIsSafe } from '@/lib/logoUpload';
import { ICONS, manifestFor, renderIcon, shortName } from '@/lib/appIcons';

/**
 * Branding (PR 1.2): color contrast, logo validation, and the installable
 * app's manifest and icons.
 */

describe('color contrast', () => {
  it('computes WCAG ratios', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrast('#ffffff', '#ffffff')).toBeCloseTo(1, 5);
    expect(contrast('#777777', '#ffffff')).toBeCloseTo(4.48, 2);
  });

  it('normalizes hex input and rejects anything else', () => {
    expect(normalizeHex('#ABCDEF')).toBe('#abcdef');
    expect(normalizeHex('abc')).toBe('#aabbcc');
    expect(normalizeHex(' #0b1d3a ')).toBe('#0b1d3a');
    for (const bad of ['red', '#12345', '#1234567', 'rgb(0,0,0)', '', null, 42, '#ggg000', 'url(x)']) {
      expect(normalizeHex(bad), String(bad)).toBeNull();
    }
  });

  it('picks black or white text, whichever reads better', () => {
    expect(readableTextOn('#ffffff')).toBe('#000000');
    expect(readableTextOn('#ffff00')).toBe('#000000');
    expect(readableTextOn('#0b1d3a')).toBe('#ffffff');
    expect(readableTextOn('#000000')).toBe('#ffffff');
  });

  it('ensureContrast darkens or lightens just enough', () => {
    const c = ensureContrast('#ffff00', '#ffffff');
    expect(contrast(c, '#ffffff')).toBeGreaterThanOrEqual(AA);
    expect(ensureContrast('#000000', '#ffffff')).toBe('#000000');
    expect(contrast(ensureContrast('#111111', '#000000'), '#000000')).toBeGreaterThanOrEqual(AA);
  });

  /** Every text/background pair the theme defines meets AA, whatever the colors. */
  const assertAA = (primary: string | null, accent: string | null) => {
    const v = brandTheme(primary, accent).vars;
    const label = `${primary} / ${accent}`;
    expect(contrast(v['--on-accent'], v['--accent']), `${label} on-accent`).toBeGreaterThanOrEqual(AA);
    expect(contrast(v['--on-primary'], v['--brand-primary']), `${label} on-primary`).toBeGreaterThanOrEqual(AA);
    expect(contrast(v['--accent-text'], '#ffffff'), `${label} accent-text/white`).toBeGreaterThanOrEqual(AA);
    expect(contrast(v['--accent-text'], '#f7f8fa'), `${label} accent-text/bg`).toBeGreaterThanOrEqual(AA);
    expect(contrast(v['--sidebar-text'], v['--sidebar-bg']), `${label} sidebar-text`).toBeGreaterThanOrEqual(AA);
    expect(contrast(v['--sidebar-text-strong'], v['--sidebar-bg']), `${label} sidebar-strong`).toBeGreaterThanOrEqual(AA);
    expect(contrast(v['--sidebar-text-active'], v['--sidebar-bg']), `${label} sidebar-active`).toBeGreaterThanOrEqual(AA);
    expect(contrast(v['--sidebar-text-muted'], v['--sidebar-bg']), `${label} sidebar-muted`).toBeGreaterThanOrEqual(3);
  };

  it('the default theme meets AA with white button text', () => {
    assertAA(null, null);
    const v = brandTheme(null, null).vars;
    expect(v['--accent']).toBe(DEFAULT_ACCENT.toLowerCase());
    expect(v['--brand-primary']).toBe(DEFAULT_PRIMARY.toLowerCase());
    expect(v['--on-accent']).toBe('#ffffff');
  });

  it.each([
    ['#ffffff', '#ffffff'], ['#000000', '#000000'], ['#ffffff', '#ffff00'], ['#000000', '#111111'],
    ['#f5f5dc', '#ffd700'], ['#7f7f7f', '#808080'], ['#fefefe', '#00ff00'], ['#010101', '#0000ff'],
  ])('very light and very dark colors still meet AA: %s / %s', (p, a) => assertAA(p, a));

  it('meets AA for a sweep of colors', () => {
    const steps = ['00', '33', '66', '99', 'cc', 'ff'];
    for (const r of steps) for (const g of steps) for (const b of steps) {
      const c = `#${r}${g}${b}`;
      assertAA(c, c);
      assertAA('#0b1d3a', c);
      assertAA(c, '#00c853');
    }
  });

  it('warns when it had to adjust the accent', () => {
    expect(brandTheme('#0b1d3a', '#ffff00').warnings).toContain('accentText');
    expect(brandTheme('#ffffff', '#ffffff').warnings).toEqual(expect.arrayContaining(['accentText', 'accentOnPrimary']));
    expect(brandTheme('#ffffff', '#0b1d3a').warnings).toEqual([]);
  });

  it('falls back to the default for invalid stored values', () => {
    expect(brandTheme('javascript:alert(1)', 'red').vars).toEqual(brandTheme(null, null).vars);
  });
});

describe('logo validation', () => {
  const png = (w = 64, h = 64) => sharp({ create: { width: w, height: h, channels: 4, background: '#ff0000' } }).png().toBuffer();
  const jpeg = () => sharp({ create: { width: 40, height: 20, channels: 3, background: '#00ff00' } }).jpeg().toBuffer();
  const webp = () => sharp({ create: { width: 40, height: 20, channels: 3, background: '#0000ff' } }).webp().toBuffer();
  const bytes = (s: string) => new TextEncoder().encode(s);
  const SAFE_SVG = '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient></defs><rect width="10" height="10" fill="url(#g)"/><use href="#g"/></svg>';

  it('recognizes images by their signature, not their name', async () => {
    expect(sniffLogo(await png())).toBe('png');
    expect(sniffLogo(await jpeg())).toBe('jpeg');
    expect(sniffLogo(await webp())).toBe('webp');
    expect(sniffLogo(bytes(SAFE_SVG))).toBe('svg');
    expect(sniffLogo(bytes('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBe('svg');
    expect(sniffLogo(bytes('GIF89a....'))).toBeNull();
    expect(sniffLogo(bytes('<html><body>hi</body></html>'))).toBeNull();
    expect(sniffLogo(bytes('%PDF-1.7'))).toBeNull();
  });

  it.each([
    ['script', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
    ['event handler', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>'],
    ['event handler on a child', '<svg xmlns="http://www.w3.org/2000/svg"><rect ONCLICK = "x()"/></svg>'],
    ['foreignObject', '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div/></foreignObject></svg>'],
    ['external image', '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.com/x.png"/></svg>'],
    ['local file', '<svg xmlns="http://www.w3.org/2000/svg"><image xlink:href="file:///etc/passwd"/></svg>'],
    ['javascript link', '<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript:alert(1)"><rect/></a></svg>'],
    ['external use', '<svg xmlns="http://www.w3.org/2000/svg"><use href="other.svg#x"/></svg>'],
    ['entity', '<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg>&x;</svg>'],
    ['stylesheet import', '<svg xmlns="http://www.w3.org/2000/svg"><style>@import url(https://evil.com/a.css);</style></svg>'],
    ['css url', '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:url(https://evil.com/x)"/></svg>'],
  ])('rejects an SVG with %s', async (_label, svg) => {
    expect(svgIsSafe(svg)).toBe(false);
    expect(await processLogo(bytes(svg))).toMatchObject({ ok: false });
  });

  it('accepts a plain SVG and rasterizes it to PNG (no SVG is ever stored)', async () => {
    expect(svgIsSafe(SAFE_SVG)).toBe(true);
    const r = await processLogo(bytes(SAFE_SVG));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.kind).toBe('svg');
    expect(sniffLogo(r.png)).toBe('png');
  });

  it('re-encodes PNG, JPEG and WebP as PNG, at most 1024 px', async () => {
    for (const make of [() => png(), jpeg, webp, () => png(3000, 1500)]) {
      const r = await processLogo(await make());
      expect(r.ok).toBe(true);
      if (!r.ok) continue;
      const meta = await sharp(r.png).metadata();
      expect(meta.format).toBe('png');
      expect(Math.max(meta.width!, meta.height!)).toBeLessThanOrEqual(1024);
    }
  });

  it('rejects files over 2 MB, unknown types, and corrupt images', async () => {
    const big = new Uint8Array(MAX_LOGO_BYTES + 1);
    big.set(await png());
    expect(await processLogo(big)).toEqual({ ok: false, reason: 'too_large' });
    expect(await processLogo(bytes('just some text'))).toEqual({ ok: false, reason: 'unsupported_type' });
    const fake = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5]);
    expect(await processLogo(fake)).toEqual({ ok: false, reason: 'invalid_image' });
  });

  it('only our Blob store counts as ours', () => {
    expect(isOurBlobUrl('https://abc123.public.blob.vercel-storage.com/churches/x/logo.png')).toBe(true);
    expect(isOurBlobUrl('https://evil.com/logo.png')).toBe(false);
    expect(isOurBlobUrl('http://abc.public.blob.vercel-storage.com/x.png')).toBe(false);
    expect(isOurBlobUrl('https://public.blob.vercel-storage.com.evil.com/x.png')).toBe(false);
    expect(isOurBlobUrl(null)).toBe(false);
  });
});

describe('installable app', () => {
  const church = { name: 'CityChurch', logo_url: null, primary_color: '#123456', accent_color: '#ff8800' };

  it("a church's manifest: its name, color, start page and versioned icons", () => {
    const m = manifestFor(church);
    expect(m).toMatchObject({ name: 'CityChurch', short_name: 'CityChurch', start_url: '/dashboard', display: 'standalone', theme_color: '#123456' });
    expect(m.icons.map((i) => [i.sizes, i.purpose])).toEqual([['192x192', 'any'], ['512x512', 'any'], ['512x512', 'maskable']]);
    for (const i of m.icons) expect(i.src).toMatch(/^\/icons\/[a-z0-9-]+\.png\?v=[a-z0-9]+$/);
  });

  it('the apex (no church) gets the Good Servant manifest', () => {
    const m = manifestFor(null);
    expect(m).toMatchObject({ name: 'Good Servant', short_name: 'Good Servant', start_url: '/', theme_color: DEFAULT_PRIMARY.toLowerCase() });
  });

  it('icon URLs change when the logo or colors change', () => {
    const a = manifestFor(church).icons[0].src;
    expect(manifestFor({ ...church, primary_color: '#654321' }).icons[0].src).not.toBe(a);
    expect(manifestFor({ ...church, logo_url: 'https://x.public.blob.vercel-storage.com/l.png' }).icons[0].src).not.toBe(a);
  });

  it('short names fit under a home-screen icon', () => {
    expect(shortName('CityChurch')).toBe('CityChurch');
    expect(shortName('Iglesia Bautista Central')).toBe('Iglesia');
    expect(shortName('Supercalifragilistic Church')).toHaveLength(12);
  });

  it('renders every icon at its size, opaque, from the default mark when there is no logo', async () => {
    for (const [file, { size }] of Object.entries(ICONS)) {
      const png = await renderIcon(file as keyof typeof ICONS, church);
      const meta = await sharp(png).metadata();
      expect([file, meta.format, meta.width, meta.height]).toEqual([file, 'png', size, size]);
      const { channels } = await sharp(png).stats();
      if (channels.length === 4) expect(channels[3].min).toBe(255); // no transparency (iOS)
    }
  });
});
