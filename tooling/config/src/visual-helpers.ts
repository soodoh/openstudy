import type { FrameLocator, Locator, Page } from "@playwright/test";

/**
 * Default deterministic UTC timestamp for visual regression tests (`2026-01-15T12:00:00.000Z`).
 * Chosen near the middle of a month/day so relative dates, calendar heatmaps, and due counts
 * stay identical regardless of when tests run.
 */
export const DEFAULT_VISUAL_CLOCK_ISO = "2026-01-15T12:00:00.000Z";

export interface StableValueOptions {
  readonly timeoutMs?: number;
  readonly stableMs?: number;
  readonly pollIntervalMs?: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly label?: string;
}

export interface CardSandboxReadyOptions {
  readonly expectSide?: "front" | "back";
  /**
   * - `true`: require `data-openstudy-mathjax="ready"` inside the opaque iframe (ADR-0010).
   * - `false`: skip MathJax readiness checks.
   * - `"auto"` (default): wait when MathJax is loading or injected, failing on `"error"`.
   */
  readonly expectMathJax?: boolean | "auto";
  readonly timeoutMs?: number;
  readonly stableMs?: number;
  readonly pollIntervalMs?: number;
}

export interface VisualReadyOptions {
  /** Wait for every visible `<iframe sandbox="allow-scripts">` card stage to settle (default: `true`). */
  readonly waitForCardIframes?: boolean;
  readonly cardSandbox?: CardSandboxReadyOptions;
  /** Number of `requestAnimationFrame` ticks to wait after settlement (default: `2`). */
  readonly animationFrames?: number;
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

/**
 * Waits for `document.fonts.ready` inside the host page or an opaque `<iframe sandbox="allow-scripts">`.
 */
export async function waitForFontsReady(target: Page | FrameLocator): Promise<void> {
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

async function decodeImagesInNode(root: Document | Element): Promise<void> {
  const images: HTMLImageElement[] =
    root instanceof HTMLImageElement ? [root] : Array.from(root.querySelectorAll("img"));

  await Promise.all(
    images.map(async (img) => {
      if (!img.getAttribute("src") && !img.currentSrc) {
        return;
      }
      if (!img.complete) {
        await new Promise<void>((resolve) => {
          const done = () => {
            img.removeEventListener("load", done);
            img.removeEventListener("error", done);
            resolve();
          };
          img.addEventListener("load", done, { once: true });
          img.addEventListener("error", done, { once: true });
          setTimeout(done, 5_000);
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
    await target.evaluate(async () => {
      const images = Array.from(document.querySelectorAll("img"));
      await Promise.all(
        images.map(async (img) => {
          if (!img.getAttribute("src") && !img.currentSrc) {
            return;
          }
          if (!img.complete) {
            await new Promise<void>((resolve) => {
              const done = () => {
                img.removeEventListener("load", done);
                img.removeEventListener("error", done);
                resolve();
              };
              img.addEventListener("load", done, { once: true });
              img.addEventListener("error", done, { once: true });
              setTimeout(done, 5_000);
            });
          }
          if (img.naturalWidth > 0 && typeof img.decode === "function") {
            await img.decode().catch(() => {});
          }
        }),
      );
    });
    return;
  }
  await target.evaluate(decodeImagesInNode);
}

/**
 * Awaits `frames` consecutive `requestAnimationFrame` paints inside the page or opaque frame.
 */
export async function waitForAnimationFrames(
  target: Page | FrameLocator,
  frames = 2,
): Promise<void> {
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

/**
 * Polls `measure()` until consecutive values compare equal for at least `stableMs`.
 */
export async function waitForStableValue<T>(
  measure: () => Promise<T>,
  isEqual: (previous: T, current: T) => boolean,
  options: StableValueOptions = {},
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
      throw new Error(`Timed out waiting for ${label} to stabilize after ${timeoutMs}ms`);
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

interface CardSandboxMetrics {
  readonly contentHeight: number;
  readonly boxHeight: number;
  readonly qaHeight: number;
}

/**
 * Waits for an OpenStudy opaque `<iframe sandbox="allow-scripts">` CardStage (ADR-0010) to finish
 * mounting, typesetting MathJax SVGs (when applicable), loading fonts/images inside the frame, and
 * settling its `ResizeObserver`-driven height before a visual snapshot.
 */
export async function waitForCardSandboxReady(
  iframe: Locator,
  options: CardSandboxReadyOptions = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const stableMs = options.stableMs ?? 150;
  const pollIntervalMs = options.pollIntervalMs ?? 30;
  const expectMathJax = options.expectMathJax ?? "auto";
  const deadline = Date.now() + timeoutMs;

  await iframe.waitFor({ state: "visible", timeout: timeoutMs });

  const sandboxAttr = await iframe.getAttribute("sandbox");
  if (sandboxAttr !== "allow-scripts") {
    throw new Error(
      `Expected CardStage iframe to enforce sandbox="allow-scripts" (ADR-0010), got "${String(sandboxAttr)}"`,
    );
  }

  const frame = iframe.contentFrame();
  const qa = frame.locator("#qa");
  const frameHtml = frame.locator("html");
  const mathScript = frame.locator("script[data-openstudy-mathjax]");

  await qa.waitFor({ state: "attached", timeout: Math.max(1_000, deadline - Date.now()) });

  // Wait for expected side, positive reported height, and MathJax settlement.
  while (true) {
    const side = await iframe.getAttribute("data-side");
    const contentHeight = Number(await iframe.getAttribute("data-content-height"));
    const mathState = await frameHtml.getAttribute("data-openstudy-mathjax");
    const hasMathScript = (await mathScript.count()) > 0;

    if (mathState === "error") {
      throw new Error("CardStage MathJax rendering failed (data-openstudy-mathjax=error)");
    }

    const sideReady = !options.expectSide || side === options.expectSide;
    const heightReady = Number.isFinite(contentHeight) && contentHeight > 0;
    const mathReady =
      expectMathJax === false
        ? true
        : expectMathJax === true
          ? mathState === "ready"
          : mathState !== "loading" && (!hasMathScript || mathState === "ready");

    if (sideReady && heightReady && mathReady) {
      break;
    }

    if (Date.now() >= deadline) {
      throw new Error(
        `Timed out waiting for CardStage iframe readiness (side=${String(side)}, contentHeight=${String(contentHeight)}, mathJax=${String(mathState)})`,
      );
    }
    await defaultSleep(pollIntervalMs);
  }

  await waitForFontsReady(frame);
  await waitForImagesDecoded(frame);

  await waitForStableValue<CardSandboxMetrics>(
    async () => {
      const contentHeight = Number(await iframe.getAttribute("data-content-height"));
      const box = await iframe.boundingBox();
      const qaHeight = await qa.evaluate((el) => Math.ceil(el.getBoundingClientRect().height));
      return {
        contentHeight: Number.isFinite(contentHeight) ? contentHeight : 0,
        boxHeight: box ? Math.ceil(box.height) : 0,
        qaHeight,
      };
    },
    (prev, curr) =>
      curr.contentHeight > 0 &&
      curr.boxHeight > 0 &&
      prev.contentHeight === curr.contentHeight &&
      prev.boxHeight === curr.boxHeight &&
      prev.qaHeight === curr.qaHeight,
    {
      timeoutMs: Math.max(1_000, deadline - Date.now()),
      stableMs,
      pollIntervalMs,
      label: "CardStage iframe height",
    },
  );

  await waitForAnimationFrames(frame, 2);
  await waitForAnimationFrames(iframe.page(), 2);
}

/**
 * Waits for fonts, images, visible opaque `<iframe sandbox="allow-scripts">` CardStages, and final
 * browser paint frames so visual snapshots capture a settled UI state.
 */
export async function waitForVisualReady(
  page: Page,
  options: VisualReadyOptions = {},
): Promise<void> {
  await waitForFontsReady(page);
  await waitForImagesDecoded(page);

  if (options.waitForCardIframes !== false) {
    const iframes = page.locator('iframe[sandbox="allow-scripts"]');
    const count = await iframes.count();
    for (let i = 0; i < count; i += 1) {
      const iframe = iframes.nth(i);
      if (await iframe.isVisible()) {
        await waitForCardSandboxReady(iframe, options.cardSandbox);
      }
    }
  }

  await waitForAnimationFrames(page, options.animationFrames ?? 2);
}
