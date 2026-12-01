/**
 * The Good Servant mark: a person above an open basin (the servant's towel
 * and basin of John 13), on the default primary color. Our own SVG, so it
 * is safe to inline and to rasterize for the default app icons.
 */
export function brandMarkSvg(opts: { size?: number; background?: boolean } = {}): string {
  const size = opts.size ?? 64;
  const bg = opts.background !== false ? '<rect width="64" height="64" rx="14" fill="#0B1D3A"/>' : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64">${bg}`
    + '<circle cx="32" cy="19" r="7" fill="#FFFFFF"/>'
    + '<path d="M13 31h38a19 19 0 0 1-38 0z" fill="#33995F"/>'
    + '<path d="M20 31h24" stroke="#FFFFFF" stroke-width="3" stroke-linecap="round"/>'
    + '</svg>';
}
