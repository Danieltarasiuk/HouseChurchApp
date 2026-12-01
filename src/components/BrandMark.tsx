import { brandMarkSvg } from '@/lib/brandMark';

/** The Good Servant mark, inline (see src/lib/brandMark.ts). */
export function BrandMark({ size = 32 }: { size?: number }) {
  return (
    <span
      className="brand-mark"
      role="img"
      aria-label="Good Servant"
      style={{ display: 'inline-flex', width: size, height: size }}
      dangerouslySetInnerHTML={{ __html: brandMarkSvg({ size }) }}
    />
  );
}
