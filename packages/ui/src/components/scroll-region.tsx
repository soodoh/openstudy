import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../lib/utils";

export interface ScrollRegionProps extends Omit<HTMLAttributes<HTMLElement>, "tabIndex"> {
  /** Names the region for screen readers; required because the region is a tab stop. */
  readonly "aria-label"?: string;
  readonly "aria-labelledby"?: string;
  readonly children: ReactNode;
}

/**
 * A horizontally scrollable region (usually a wide table) that keyboard users can focus and
 * scroll with the arrow keys even when it holds no focusable content (WCAG 2.1.1,
 * axe `scrollable-region-focusable`).
 */
export function ScrollRegion({ className, children, ...props }: ScrollRegionProps) {
  return (
    <section
      {...props}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll container without focusable content must be a tab stop so keyboard users can scroll it.
      tabIndex={0}
      className={cn(
        "overflow-x-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    >
      {children}
    </section>
  );
}
