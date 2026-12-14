import type { FrameLocator, Locator, Page } from "@playwright/test";

/**
 * Default deterministic UTC timestamp for visual regression tests (`2026-01-15T12:00:00.000Z`).
 * Chosen near the middle of a month/day so relative dates, calendar heatmaps, and due counts
 * stay identical regardless of when tests run.
 */
export const DEFAULT_VISUAL_CLOCK_ISO = "2026-01-15T12:00:00.000Z";

export type VisualTheme = "light" | "dark";

export interface CardSandboxReadyOptions {
  readonly expectSide?: "front" | "back";
  /**
   * - `true`: require `data-openstudy-mathjax="ready"` (ADR-0010).
   * - `false`: skip MathJax readiness checks.
   * - `"auto"` (default): wait while `data-openstudy-mathjax="loading"`, fail fast on `"error"`.
   */
  readonly expectMathJax?: boolean | "auto";
  /**
   * Verify iframe `body.card.nightMode` matches theme (default: `"auto"`, derived from host
   * `html[data-resolved-theme]` / `html.dark`; pass `false` to skip or `"light"`/`"dark"` to override).
   */
  readonly expectTheme?: VisualTheme | "auto" | false;
  readonly timeoutMs?: number;
  readonly stableMs?: number;
  readonly pollIntervalMs?: number;
}

export interface VisualInteractionSettleOptions {
  /** Move pointer to `(0, 0)` to clear hover states (default: `true`). */
  readonly clearPointer?: boolean;
  /** Clear text selection and blur host + visible CardStage iframe focus (default: `true`). */
  readonly clearFocus?: boolean;
  /** Reset host window scroll to `(0, 0)` (default: `true`). */
  readonly resetScroll?: boolean;
}

export interface VisualReadyOptions {
  /** Wait for every visible `<iframe sandbox="allow-scripts">` card stage to settle (default: `true`). */
  readonly waitForCardIframes?: boolean;
  readonly cardSandbox?: CardSandboxReadyOptions;
  /**
   * Opt-in interaction settling run AFTER card iframe settlement and BEFORE final animation frames.
   * Pass `true` for full cleanup or an options object to customize individual steps (default: `false`).
   */
  readonly settleInteraction?: boolean | VisualInteractionSettleOptions;
  /** Number of `requestAnimationFrame` ticks to wait after settlement (default: `2`). */
  readonly animationFrames?: number;
}

export interface SetVisualThemeOptions {
  /** Wait for visible CardStage iframes to sync `body.card.nightMode` (default: `true`). */
  readonly waitForCardIframes?: boolean;
  readonly timeoutMs?: number;
  readonly pollIntervalMs?: number;
}

interface StableValueOptions<T> {
  readonly timeoutMs?: number;
  readonly stableMs?: number;
  readonly pollIntervalMs?: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly label?: string;
  readonly formatError?: (last: T) => string;
}

interface CardSandboxFrameSnapshot {
  readonly renderedSide: string | null;
  readonly mathState: string | null;
  readonly hasNightMode: boolean;
  readonly hasContent: boolean;
  readonly qaHeight: number;
  readonly imagesComplete: boolean;
  readonly fontsLoaded: boolean;
}

interface CardSandboxMetrics extends CardSandboxFrameSnapshot {
  readonly hostSide: string | null;
  readonly hostTheme: VisualTheme | null;
  readonly contentHeight: number;
  readonly boxHeight: number;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPage(target: Page | FrameLocator | Locator): target is Page {
  return "goto" in target && typeof target.goto === "function";
}

function isFrameLocator(target: Page | FrameLocator | Locator): target is FrameLocator {
  return !("evaluate" in target);
}

/**
 * Pins `Date` / `Date.now()` in the browser context via Playwright's `page.clock.setFixedTime`
 * while keeping timers, `ResizeObserver`, and `requestAnimationFrame` flowing normally.
 */
export async function pinVisualClock(
  page: Page,
  time: Date | number | string = DEFAULT_VISUAL_CLOCK_ISO,
): Promise<void> {
  await page.clock.setFixedTime(time);
}

async function waitForFontsReady(target: Page | FrameLocator): Promise<void> {
  if (isFrameLocator(target)) {
    await target.locator("html").evaluate(async () => {
      if (document.fonts) {
        await document.fonts.ready;
      }
    });
    return;
  }
  await target.evaluate(async () => {
    if (document.fonts) {
      await document.fonts.ready;
    }
  });
}

async function decodeImagesInNode(root?: Document | Element): Promise<void> {
  const container = root ?? document;
  const images: HTMLImageElement[] =
    container instanceof HTMLImageElement
      ? [container]
      : Array.from(container.querySelectorAll("img"));

  await Promise.all(
    images.map(async (img) => {
      if (!img.getAttribute("src") && !img.currentSrc) {
        return;
      }
      if (!img.complete) {
        await new Promise<void>((resolve) => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const done = () => {
            if (timer !== undefined) {
              clearTimeout(timer);
              timer = undefined;
            }
            img.removeEventListener("load", done);
            img.removeEventListener("error", done);
            resolve();
          };
          img.addEventListener("load", done, { once: true });
          img.addEventListener("error", done, { once: true });
          timer = setTimeout(done, 5_000);
        });
      }
      if (img.naturalWidth > 0 && typeof img.decode === "function") {
        await img.decode().catch(() => {
          // Ignore decode rejections for malformed/aborted images so tests do not hang.
        });
      }
    }),
  );
}

/**
 * Waits for all `<img>` elements in a page, opaque frame, or locator subtree to finish loading
 * and decoding before taking a screenshot.
 */
export async function waitForImagesDecoded(target: Page | FrameLocator | Locator): Promise<void> {
  if (isFrameLocator(target)) {
    await target.locator("html").evaluate(decodeImagesInNode);
    return;
  }
  if (isPage(target)) {
    await target.evaluate(decodeImagesInNode as () => Promise<void>);
    return;
  }
  await target.evaluate(decodeImagesInNode);
}

async function waitForAnimationFrames(target: Page | FrameLocator, frames = 2): Promise<void> {
  const count = Math.max(1, Math.floor(frames));
  if (isFrameLocator(target)) {
    await target.locator("html").evaluate(async (_el, remaining) => {
      for (let i = 0; i < remaining; i += 1) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }
    }, count);
    return;
  }
  await target.evaluate(async (remaining) => {
    for (let i = 0; i < remaining; i += 1) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    }
  }, count);
}

async function waitForStableValue<T>(
  measure: () => Promise<T>,
  isEqual: (previous: T, current: T) => boolean,
  options: StableValueOptions<T> = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const stableMs = options.stableMs ?? 150;
  const pollIntervalMs = options.pollIntervalMs ?? 30;
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? defaultSleep;
  const label = options.label ?? "value";

  const start = now();
  let lastValue = await measure();
  let stableSince = start;
  let consecutiveMatches = 0;

  while (true) {
    if (now() - start >= timeoutMs) {
      throw new Error(
        options.formatError
          ? options.formatError(lastValue)
          : `Timed out waiting for ${label} to stabilize after ${timeoutMs}ms`,
      );
    }
    await sleep(pollIntervalMs);
    const current = await measure();
    const elapsedNow = now();
    if (isEqual(lastValue, current)) {
      consecutiveMatches += 1;
      if (consecutiveMatches >= 1 && elapsedNow - stableSince >= stableMs) {
        return current;
      }
    } else {
      lastValue = current;
      stableSince = elapsedNow;
      consecutiveMatches = 0;
    }
  }
}

async function readHostTheme(page: Page): Promise<VisualTheme> {
  return page.evaluate(() => {
    const root = document.documentElement;
    const attr = root.getAttribute("data-resolved-theme");
    if (attr === "dark" || attr === "light") {
      return attr;
    }
    return root.classList.contains("dark") ? "dark" : "light";
  });
}

function inspectCardSandboxFrame(): CardSandboxFrameSnapshot {
  const root = document.documentElement;
  const body = document.body;
  const qa = document.getElementById("qa");
  const renderedSide = root.getAttribute("data-openstudy-side");
  const mathState = root.getAttribute("data-openstudy-mathjax");
  const hasNightMode = body ? body.classList.contains("nightMode") : false;
  const hasContent =
    qa !== null &&
    qa.childNodes.length > 0 &&
    ((qa.textContent ?? "").trim().length > 0 ||
      qa.querySelector("img, svg, canvas, video, input, button, hr, table, mjx-container") !==
        null);
  const qaHeight = qa ? Math.ceil(qa.getBoundingClientRect().height) : 0;
  const imgs = Array.from(document.querySelectorAll("img"));
  const imagesComplete = imgs.every((img) => {
    if (!img.getAttribute("src") && !img.currentSrc) {
      return true;
    }
    return img.complete;
  });
  const fontsLoaded = !document.fonts || document.fonts.status === "loaded";

  return {
    renderedSide,
    mathState,
    hasNightMode,
    hasContent,
    qaHeight,
    imagesComplete,
    fontsLoaded,
  };
}

async function waitForCardSandboxReady(
  iframe: Locator,
  options: CardSandboxReadyOptions = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const stableMs = options.stableMs ?? 150;
  const pollIntervalMs = options.pollIntervalMs ?? 30;
  const expectMathJax = options.expectMathJax ?? "auto";
  const expectTheme = options.expectTheme ?? "auto";
  const deadline = Date.now() + timeoutMs;

  await iframe.waitFor({ state: "visible", timeout: timeoutMs });

  const sandboxAttr = await iframe.getAttribute("sandbox");
  if (sandboxAttr !== "allow-scripts") {
    throw new Error(
      `Expected CardStage iframe to enforce sandbox="allow-scripts" (ADR-0010), got "${String(sandboxAttr)}"`,
    );
  }

  const page = iframe.page();
  const frame = iframe.contentFrame();
  const qa = frame.locator("#qa");
  const frameHtml = frame.locator("html");

  await qa.waitFor({ state: "attached", timeout: Math.max(1, deadline - Date.now()) });

  const isMetricsReady = (metrics: CardSandboxMetrics): boolean => {
    const targetSide =
      options.expectSide ??
      (metrics.hostSide === "front" || metrics.hostSide === "back" ? metrics.hostSide : undefined);
    const sideReady =
      !targetSide || (metrics.hostSide === targetSide && metrics.renderedSide === targetSide);
    const contentReady = metrics.hasContent && metrics.qaHeight > 0;
    const heightReady = metrics.contentHeight > 0 && metrics.boxHeight > 0;
    const mathReady =
      expectMathJax === false
        ? true
        : expectMathJax === true
          ? metrics.mathState === "ready"
          : metrics.mathState !== "loading" && metrics.mathState !== "error";
    const expectedTheme: VisualTheme | null =
      expectTheme === false ? null : expectTheme === "auto" ? metrics.hostTheme : expectTheme;
    const themeReady =
      expectedTheme === null || metrics.hasNightMode === (expectedTheme === "dark");
    const mediaReady = metrics.imagesComplete && metrics.fontsLoaded;
    return sideReady && contentReady && heightReady && mathReady && themeReady && mediaReady;
  };

  await waitForStableValue<CardSandboxMetrics>(
    async () => {
      const hostSide = await iframe.getAttribute("data-side");
      const rawContentHeight = Number(await iframe.getAttribute("data-content-height"));
      const box = await iframe.boundingBox();
      const hostTheme = expectTheme === "auto" ? await readHostTheme(page) : null;
      const frameState = await frameHtml.evaluate(inspectCardSandboxFrame);

      if (expectMathJax !== false && frameState.mathState === "error") {
        throw new Error("CardStage MathJax rendering failed (data-openstudy-mathjax=error)");
      }

      return {
        hostSide,
        hostTheme,
        contentHeight: Number.isFinite(rawContentHeight) ? rawContentHeight : 0,
        boxHeight: box ? Math.ceil(box.height) : 0,
        renderedSide: frameState.renderedSide,
        mathState: frameState.mathState,
        hasNightMode: frameState.hasNightMode,
        hasContent: frameState.hasContent,
        qaHeight: frameState.qaHeight,
        imagesComplete: frameState.imagesComplete,
        fontsLoaded: frameState.fontsLoaded,
      };
    },
    (prev, curr) =>
      isMetricsReady(prev) &&
      isMetricsReady(curr) &&
      prev.hostSide === curr.hostSide &&
      prev.hostTheme === curr.hostTheme &&
      prev.renderedSide === curr.renderedSide &&
      prev.mathState === curr.mathState &&
      prev.hasNightMode === curr.hasNightMode &&
      prev.contentHeight === curr.contentHeight &&
      prev.boxHeight === curr.boxHeight &&
      prev.qaHeight === curr.qaHeight,
    {
      timeoutMs: Math.max(1, deadline - Date.now()),
      stableMs,
      pollIntervalMs,
      label: "CardStage iframe readiness",
      formatError: (last) =>
        `Timed out waiting for CardStage iframe readiness after ${timeoutMs}ms (hostSide=${String(last.hostSide)}, renderedSide=${String(last.renderedSide)}, hasContent=${String(last.hasContent)}, qaHeight=${String(last.qaHeight)}, contentHeight=${String(last.contentHeight)}, boxHeight=${String(last.boxHeight)}, mathJax=${String(last.mathState)}, hasNightMode=${String(last.hasNightMode)}, hostTheme=${String(last.hostTheme)}, imagesComplete=${String(last.imagesComplete)}, fontsLoaded=${String(last.fontsLoaded)})`,
    },
  );

  await waitForFontsReady(frame);
  await waitForImagesDecoded(frame);
  await waitForAnimationFrames(frame, 2);
}

async function settleVisualInteraction(
  page: Page,
  setting: true | VisualInteractionSettleOptions,
  includeCardIframes: boolean,
): Promise<void> {
  const opts: VisualInteractionSettleOptions = setting === true ? {} : setting;
  const clearPointer = opts.clearPointer !== false;
  const clearFocus = opts.clearFocus !== false;
  const resetScroll = opts.resetScroll !== false;

  if (clearPointer) {
    await page.mouse.move(0, 0);
  }

  if (clearFocus || resetScroll) {
    await page.evaluate(
      ({ shouldClearFocus, shouldResetScroll }) => {
        if (shouldClearFocus) {
          window.getSelection()?.removeAllRanges();
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
        }
        if (shouldResetScroll) {
          window.scrollTo(0, 0);
        }
      },
      { shouldClearFocus: clearFocus, shouldResetScroll: resetScroll },
    );
  }

  if (clearFocus && includeCardIframes) {
    const iframes = page.locator('iframe[sandbox="allow-scripts"]');
    const count = await iframes.count();
    for (let i = 0; i < count; i += 1) {
      const iframe = iframes.nth(i);
      if (await iframe.isVisible()) {
        const frame = iframe.contentFrame();
        await frame.locator("html").evaluate(() => {
          window.getSelection()?.removeAllRanges();
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
        });
        await waitForAnimationFrames(frame, 2);
      }
    }
  }
}

function isRetryableFrameEvalError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return (
    error.name === "TimeoutError" ||
    /Execution context was destroyed|Cannot find context|Frame was detached|Timeout \d+ms exceeded/i.test(
      error.message,
    )
  );
}

/**
 * Switches the browser `prefers-color-scheme` media feature, waits for the host `<html>`
 * `data-resolved-theme` attribute and `.dark` class to match, and (unless disabled) waits for
 * every visible opaque `CardStage` iframe's `body.card.nightMode` class to synchronize.
 */
export async function setVisualTheme(
  page: Page,
  theme: VisualTheme,
  options: SetVisualThemeOptions = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const pollIntervalMs = options.pollIntervalMs ?? 30;
  const waitForCardIframes = options.waitForCardIframes !== false;
  const expectDark = theme === "dark";
  const deadline = Date.now() + timeoutMs;

  await page.emulateMedia({ colorScheme: theme });

  while (true) {
    const hostState = await page.evaluate(() => {
      const root = document.documentElement;
      return {
        resolvedTheme: root.getAttribute("data-resolved-theme"),
        hasDarkClass: root.classList.contains("dark"),
      };
    });

    if (hostState.resolvedTheme === theme && hostState.hasDarkClass === expectDark) {
      break;
    }

    if (Date.now() >= deadline) {
      throw new Error(
        `Timed out waiting for host theme "${theme}" after ${timeoutMs}ms (data-resolved-theme=${String(hostState.resolvedTheme)}, html.dark=${String(hostState.hasDarkClass)})`,
      );
    }
    await defaultSleep(pollIntervalMs);
  }

  if (!waitForCardIframes) {
    return;
  }

  const iframes = page.locator('iframe[sandbox="allow-scripts"]');
  const count = await iframes.count();
  for (let i = 0; i < count; i += 1) {
    const iframe = iframes.nth(i);
    if (!(await iframe.isVisible())) {
      continue;
    }
    const frame = iframe.contentFrame();
    const qa = frame.locator("#qa");
    const frameHtml = frame.locator("html");
    let lastObserved: boolean | null = null;
    let lastError: unknown = null;

    while (true) {
      const remainingMs = Math.max(1, deadline - Date.now());
      try {
        await qa.waitFor({ state: "attached", timeout: remainingMs });
        const evalTimeoutMs = Math.max(1, deadline - Date.now());
        const hasNightMode = await frameHtml.evaluate(
          () => {
            const body = document.body;
            if (!body?.classList.contains("card")) {
              return null;
            }
            return body.classList.contains("nightMode");
          },
          undefined,
          { timeout: evalTimeoutMs },
        );

        lastObserved = hasNightMode;
        lastError = null;
        if (hasNightMode === expectDark) {
          break;
        }
      } catch (error) {
        if (!isRetryableFrameEvalError(error)) {
          throw error;
        }
        lastError = error;
        lastObserved = null;
      }

      if (Date.now() >= deadline) {
        const detail = lastError instanceof Error ? `, lastError=${lastError.message}` : "";
        throw new Error(
          `Timed out waiting for CardStage iframe #${i} to sync body.card.nightMode=${String(expectDark)} for theme "${theme}" after ${timeoutMs}ms (observed=${String(lastObserved)}${detail})`,
        );
      }
      await defaultSleep(Math.min(pollIntervalMs, Math.max(1, deadline - Date.now())));
    }
  }
}

/**
 * Waits for fonts, images, visible opaque `<iframe sandbox="allow-scripts">` CardStages,
 * optional interaction cleanup (`settleInteraction`), and final browser paint frames so visual
 * snapshots capture a settled UI state.
 */
export async function waitForVisualReady(
  page: Page,
  options: VisualReadyOptions = {},
): Promise<void> {
  await waitForFontsReady(page);
  await waitForImagesDecoded(page);

  const waitForCardIframes = options.waitForCardIframes !== false;

  if (waitForCardIframes) {
    const iframes = page.locator('iframe[sandbox="allow-scripts"]');
    const count = await iframes.count();
    for (let i = 0; i < count; i += 1) {
      const iframe = iframes.nth(i);
      if (await iframe.isVisible()) {
        await waitForCardSandboxReady(iframe, options.cardSandbox);
      }
    }
  }

  if (options.settleInteraction) {
    await settleVisualInteraction(page, options.settleInteraction, waitForCardIframes);
  }

  await waitForAnimationFrames(page, options.animationFrames ?? 2);
}
