import { forwardRef } from "react";
import type { LucideProps } from "lucide-react";

/**
 * The app logo, for the shell's `brand.icon`. The artwork is `public/favicon.svg`, so the tab icon and the
 * in-app logo cannot drift apart. The shell draws its mark small on a 2rem colored tile; the logo has a tile
 * of its own, so it ignores the requested size and covers the shell's.
 */
export const BrandMark = forwardRef<SVGSVGElement, LucideProps>(function BrandMark(_props, ref) {
  return (
    <svg ref={ref} viewBox="0 0 100 100" className="size-8 shrink-0" aria-hidden="true">
      <image href="/favicon.svg" width="100" height="100" />
    </svg>
  );
});
