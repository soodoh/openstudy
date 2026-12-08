import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

/** axe-core tags covering every WCAG 2.0 and 2.1 Level A and AA success criterion. */
export const WCAG_21_AA_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] as const;

export interface A11yRuleExclusion {
  /** axe rule id, e.g. `color-contrast`. */
  readonly rule: string;
  /** Why skipping this rule is safe here; printed with any remaining violations. */
  readonly reason: string;
}

export interface A11yRegionExclusion {
  /** CSS selector of the region axe should not scan. */
  readonly selector: string;
  /** Why skipping this region is safe here. */
  readonly reason: string;
}

export interface A11yAuditOptions {
  /** Describes the screen and state under audit; prefixes the failure message. */
  readonly label: string;
  /** Restricts the scan to these selectors (default: the whole page and its frames). */
  readonly include?: readonly string[];
  /** Narrow, justified region exclusions. */
  readonly excludeRegions?: readonly A11yRegionExclusion[];
  /** Narrow, justified rule exclusions. */
  readonly disableRules?: readonly A11yRuleExclusion[];
}

function truncate(html: string, max = 240): string {
  return html.length > max ? `${html.slice(0, max)}…` : html;
}

/**
 * Runs axe-core's WCAG 2.1 A/AA rules against the current page (including its frames)
 * and fails with one readable line per violating node.
 */
export async function expectNoA11yViolations(page: Page, options: A11yAuditOptions): Promise<void> {
  // A state change just before the scan (e.g. clicking a tab) can leave a color transition in
  // flight; axe would then sample interpolated colors. Let running transitions settle first.
  await page.evaluate(async () => {
    await Promise.allSettled(document.getAnimations().map((animation) => animation.finished));
  });
  let builder = new AxeBuilder({ page }).withTags([...WCAG_21_AA_TAGS]);
  for (const selector of options.include ?? []) {
    builder = builder.include(selector);
  }
  for (const region of options.excludeRegions ?? []) {
    builder = builder.exclude(region.selector);
  }
  if (options.disableRules && options.disableRules.length > 0) {
    builder = builder.disableRules(options.disableRules.map((exclusion) => exclusion.rule));
  }

  const { violations } = await builder.analyze();
  const lines = violations.flatMap((violation) =>
    violation.nodes.map(
      (node) =>
        `[${violation.impact ?? "unknown"}] ${violation.id}: ${violation.help} -> ${node.target.join(" >>> ")}\n    ${truncate(node.html)}\n    ${(node.failureSummary ?? "").replaceAll("\n", "\n    ")}`,
    ),
  );
  expect(lines, `WCAG 2.1 AA violations on ${options.label}`).toEqual([]);
}
