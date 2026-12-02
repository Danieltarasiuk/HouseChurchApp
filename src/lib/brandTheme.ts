/**
 * A church's brand colors as the CSS variables the app is styled with.
 *
 * Churches pick two colors (churches.primary_color, churches.accent_color,
 * '#RRGGBB' or null for the Good Servant default). Everything that sits on
 * or next to them is derived here so text always meets WCAG AA (4.5:1):
 *   - text on a brand color is black or white, whichever contrasts more
 *     (one of them always reaches 4.58:1, whatever the color)
 *   - the accent used as text on white is darkened until it reaches 4.5:1
 *   - the sidebar's selected item uses the accent, lightened or darkened
 *     until it reads on the primary color
 * Pure: the root layout, the settings preview and the icons share it.
 */

export const DEFAULT_PRIMARY = '#0B1D3A';
// A deeper green than the old #00C853, which failed AA under white text (2.3:1).
export const DEFAULT_ACCENT = '#007F37';
export const AA = 4.5;

const HEX_RE = /^#[0-9a-f]{6}$/i;

/** '#abc', 'ABCDEF', '#AbCdEf' -> '#abcdef'; null for anything else. */
export function normalizeHex(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  let v = value.trim();
  if (!v.startsWith('#')) v = `#${v}`;
  if (/^#[0-9a-f]{3}$/i.test(v)) v = `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}`;
  return HEX_RE.test(v) ? v.toLowerCase() : null;
}

type RGB = [number, number, number];

function rgb(hex: string): RGB {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex([r, g, b]: RGB): string {
  return `#${[r, g, b].map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, '0')).join('')}`;
}

/** WCAG 2.x relative luminance, 0 (black) to 1 (white). */
export function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Black or white text on this background, whichever has more contrast. */
export function readableTextOn(bg: string): '#000000' | '#ffffff' {
  return contrast(bg, '#ffffff') >= contrast(bg, '#000000') ? '#ffffff' : '#000000';
}

/** Mix two colors: t = 0 gives a, t = 1 gives b. */
export function mix(a: string, b: string, t: number): string {
  const x = rgb(a);
  const y = rgb(b);
  return toHex([0, 1, 2].map((i) => x[i] + (y[i] - x[i]) * t) as RGB);
}

/**
 * The closest shade of `color` (mixed toward black, or white on a dark
 * background) with at least `min` contrast against `bg`.
 */
export function ensureContrast(color: string, bg: string, min = AA): string {
  if (contrast(color, bg) >= min) return color;
  const toward = luminance(bg) > 0.18 ? '#000000' : '#ffffff';
  for (let t = 0.05; t <= 1.0001; t += 0.05) {
    const c = mix(color, toward, t);
    if (contrast(c, bg) >= min) return c;
  }
  return toward;
}

const rgba = (hex: string, alpha: number) => {
  const [r, g, b] = rgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

/** The lightest page surfaces the accent is drawn on as text. */
const LIGHT_SURFACES = ['#ffffff', '#f7f8fa'];

export interface BrandTheme {
  primary: string;
  accent: string;
  /** CSS custom properties for <html style>. */
  vars: Record<string, string>;
  /** Automatic adjustments the settings page explains. */
  warnings: ('accentText' | 'accentOnPrimary')[];
}

/** The theme for a church's colors (null or invalid: the Good Servant default). */
export function brandTheme(primaryColor: string | null | undefined, accentColor: string | null | undefined): BrandTheme {
  const primary = normalizeHex(primaryColor) ?? DEFAULT_PRIMARY.toLowerCase();
  const accent = normalizeHex(accentColor) ?? DEFAULT_ACCENT.toLowerCase();
  const warnings: BrandTheme['warnings'] = [];

  const onPrimary = readableTextOn(primary);
  const onAccent = readableTextOn(accent);

  // Accent as text on the page: dark enough for the lightest surface.
  const accentText = LIGHT_SURFACES.reduce((c, bg) => ensureContrast(c, bg), accent);
  if (accentText !== accent) warnings.push('accentText');

  // The sidebar's selected item: the nearest shade of the accent that reads on the primary.
  const sidebarActive = ensureContrast(accent, primary);
  if (sidebarActive !== accent) warnings.push('accentOnPrimary');

  // Secondary sidebar text: the readable color faded toward the primary, but
  // never below AA (labels) or 3:1 (section headings are large and bold).
  const sidebarText = ensureContrast(mix(onPrimary, primary, 0.4), primary, AA);
  const sidebarMuted = ensureContrast(mix(onPrimary, primary, 0.55), primary, 3);

  // A soft accent tint for chips and selected rows; its text stays AA on it.
  const accentSoftBg = mix(accent, '#ffffff', 0.92);
  const accentSoftText = ensureContrast(accentText, accentSoftBg);

  const vars: Record<string, string> = {
    '--brand-primary': primary,
    '--on-primary': onPrimary,
    '--sidebar-bg': primary,
    '--sidebar-hover': rgba(onPrimary, 0.08),
    '--sidebar-border': rgba(onPrimary, 0.1),
    '--sidebar-active-bg': rgba(sidebarActive, 0.14),
    '--sidebar-text': sidebarText,
    '--sidebar-text-muted': sidebarMuted,
    '--sidebar-text-strong': onPrimary,
    '--sidebar-text-active': sidebarActive,
    '--accent': accent,
    '--accent-hover': mix(accent, onAccent === '#ffffff' ? '#000000' : '#ffffff', 0.12),
    '--accent-soft': rgba(accent, 0.08),
    '--accent-soft-text': accentSoftText,
    '--accent-text': accentText,
    '--on-accent': onAccent,
    '--theme-color': primary,
  };
  return { primary, accent, vars, warnings };
}

/** A short, stable hash, to bust icon caches when the logo or colors change. */
export function brandVersion(church: { logo_url: string | null; primary_color: string | null; accent_color: string | null } | null): string {
  const text = church ? `${church.logo_url ?? ''}|${church.primary_color ?? ''}|${church.accent_color ?? ''}` : 'default';
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
