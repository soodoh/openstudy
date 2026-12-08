import { expect, type Locator, type Page } from "@playwright/test";

/** What a single Tab stop looks like from the page's point of view. */
interface FocusStop {
  /** Stable per-element id for this page load (`null` when focus sits on `<body>`). */
  readonly id: number | null;
  /** Short human-readable description for failure messages. */
  readonly describe: string;
  /** Whether the stop is an iframe (focus continues inside a separately-scripted document). */
  readonly isFrame: boolean;
  /** `null` when the focus indicator is visible; otherwise why it is not. */
  readonly focusProblem: string | null;
}

/**
 * Reads the focused element of the top document, giving it a stable id, and checks that it has a
 * visible focus indicator (WCAG 2.4.7): it renders a box, matches `:focus-visible`, and draws an
 * outline or a box-shadow ring.
 */
async function readFocusStop(page: Page): Promise<FocusStop> {
  return page.evaluate(async () => {
    // Let focus-driven renders and focus-ring transitions settle before sampling styles.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.allSettled(document.getAnimations().map((animation) => animation.finished));
    if (document.activeElement?.tagName === "IFRAME") {
      // The host learns that focus moved between iframes by polling (no event fires).
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    const state = window as unknown as { __kbStops?: WeakMap<Element, number>; __kbNext?: number };
    state.__kbStops ??= new WeakMap<Element, number>();
    const registry = state.__kbStops;
    const element = document.activeElement;
    if (!element || element === document.body || element === document.documentElement) {
      return { id: null, describe: "<body>", isFrame: false, focusProblem: null };
    }
    let id = registry.get(element);
    if (id === undefined) {
      id = state.__kbNext ?? 0;
      state.__kbNext = id + 1;
      registry.set(element, id);
    }
    const name =
      element.getAttribute("aria-label") ??
      element.getAttribute("data-testid") ??
      (element.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 60);
    const describe = `<${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ""}> "${name}"`;
    const isFrame = element.tagName === "IFRAME";

    const rect = element.getBoundingClientRect();
    let focusProblem: string | null = null;
    if (rect.width < 1 || rect.height < 1) {
      focusProblem = "focused element renders no box";
    } else if (!isFrame && !element.matches(":focus-visible")) {
      focusProblem = "focused element does not match :focus-visible";
    } else {
      // Indicators drawn by the element itself, or by a close wrapper whose ring is declared
      // for `:focus-within` (a static shadow on an ancestor does not count).
      const candidates: Element[] = [element];
      for (let parent = element.parentElement, depth = 0; parent && depth < 3; depth += 1) {
        if (/(^|\s)focus-within:/.test(parent.getAttribute("class") ?? "")) {
          candidates.push(parent);
        }
        parent = parent.parentElement;
      }
      const hasIndicator = candidates.some((candidate) => {
        const style = getComputedStyle(candidate);
        const outline = style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) > 0;
        const ring = style.boxShadow !== "none" && style.boxShadow !== "";
        return outline || ring;
      });
      if (!hasIndicator) {
        focusProblem = "no outline or ring is drawn while focused";
      }
    }
    return { id, describe, isFrame, focusProblem };
  });
}

/** Asserts the currently focused element shows a visible focus indicator. */
export async function expectVisibleFocus(page: Page, label: string): Promise<void> {
  const stop = await readFocusStop(page);
  expect(stop.focusProblem, `visible focus on ${stop.describe} (${label})`).toBeNull();
}

/**
 * Presses Tab until `target` is focused, asserting every stop on the way shows a
 * visible focus indicator. Fails if the target is not reached within `maxStops`.
 */
export async function tabTo(
  page: Page,
  target: Locator,
  options: { readonly label: string; readonly maxStops?: number },
): Promise<void> {
  const maxStops = options.maxStops ?? 80;
  for (let stops = 0; stops < maxStops; stops += 1) {
    await page.keyboard.press("Tab");
    const stop = await readFocusStop(page);
    expect(stop.focusProblem, `visible focus on ${stop.describe} (${options.label})`).toBeNull();
    if (await target.evaluate((element) => element === document.activeElement)) {
      return;
    }
  }
  throw new Error(`Tab did not reach the target within ${maxStops} stops (${options.label})`);
}

/**
 * Walks the page with Tab from the top of the document and asserts that:
 * - focus never gets stuck (it reaches the end of the document and wraps), so there is no
 *   keyboard trap (WCAG 2.1.2);
 * - every visible, enabled, tabbable control in the top document was a stop (WCAG 2.1.1);
 * - every stop shows a visible focus indicator (WCAG 2.4.7).
 */
export async function expectFullKeyboardTraversal(
  page: Page,
  options: { readonly label: string; readonly maxStops?: number },
): Promise<void> {
  const maxStops = options.maxStops ?? 250;
  // Start from the top of the document with nothing focused.
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(0, 0);
  });

  const visited = new Set<number>();
  const problems: string[] = [];
  let firstId: number | null = null;
  let previousId: number | null = null;
  let wrapped = false;
  for (let stops = 0; stops < maxStops; stops += 1) {
    await page.keyboard.press("Tab");
    const stop = await readFocusStop(page);
    if (stop.id === null || stop.id === firstId) {
      wrapped = true;
      break;
    }
    firstId ??= stop.id;
    // Tab moves through an iframe's own document while the iframe stays the top document's
    // active element, so consecutive stops on one iframe are progress, not a revisit.
    const stillInFrame = stop.isFrame && stop.id === previousId;
    previousId = stop.id;
    if (stillInFrame) {
      continue;
    }
    if (visited.has(stop.id)) {
      problems.push(`focus revisited ${stop.describe} before reaching the end of the page`);
      break;
    }
    visited.add(stop.id);
    if (stop.focusProblem) {
      problems.push(`${stop.describe}: ${stop.focusProblem}`);
    }
  }
  if (!wrapped) {
    problems.push(`Tab never reached the end of the page within ${maxStops} stops`);
  }

  const unreached = await page.evaluate((visitedIds) => {
    const registry = (window as unknown as { __kbStops?: WeakMap<Element, number> }).__kbStops;
    const seen = new Set(visitedIds);
    const selector = [
      "a[href]",
      "button",
      "input:not([type=hidden])",
      "select",
      "textarea",
      "iframe",
      "[tabindex]",
      '[contenteditable="true"]',
    ].join(",");
    return Array.from(document.querySelectorAll<HTMLElement>(selector))
      .filter((element) => {
        if (element.tabIndex < 0 || element.matches(":disabled") || element.closest("[inert]")) {
          return false;
        }
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        if (rect.width < 1 || rect.height < 1 || style.visibility !== "visible") {
          return false;
        }
        // Only one radio per named group is a Tab stop.
        if (element instanceof HTMLInputElement && element.type === "radio" && !element.checked) {
          const group = Array.from(
            document.querySelectorAll<HTMLInputElement>(
              `input[type=radio][name="${CSS.escape(element.name)}"]`,
            ),
          );
          if (group.some((radio) => radio.checked) || group[0] !== element) {
            return false;
          }
        }
        const id = registry?.get(element);
        return id === undefined || !seen.has(id);
      })
      .map((element) => {
        const name =
          element.getAttribute("aria-label") ??
          element.getAttribute("data-testid") ??
          element.getAttribute("name") ??
          (element.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 60);
        return `<${element.tagName.toLowerCase()}> "${name}" is not reachable with Tab`;
      });
  }, Array.from(visited));
  problems.push(...unreached);

  expect(problems, `keyboard traversal of ${options.label}`).toEqual([]);
}
