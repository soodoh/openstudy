import { expect, type Page } from "@playwright/test";

const HYDRATION_ERROR_PATTERN =
  /hydrat|did not match|server-rendered html|text content does not match/i;

export interface PageErrorGuard {
  assertClean(): void;
}

/**
 * Records uncaught `pageerror` exceptions and React hydration mismatch `console.error`
 * messages on a Playwright page so SSR/hydration regressions fail immediately.
 */
export function attachPageErrorGuard(page: Page): PageErrorGuard {
  const errors: string[] = [];

  page.on("pageerror", (error) => {
    errors.push(`pageerror: ${error.message}`);
  });

  page.on("console", (message) => {
    if (message.type() === "error" && HYDRATION_ERROR_PATTERN.test(message.text())) {
      errors.push(`hydration console.error: ${message.text()}`);
    }
  });

  return {
    assertClean() {
      expect(errors).toEqual([]);
    },
  };
}
