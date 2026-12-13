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
   * - `true`: require `data-openstudy-mathjax="ready"` and no untypeset MathJax delimiters (ADR-0010).
   * - `false`: skip MathJax readiness checks.
   * - `"auto"` (default): wait whenever `#qa` has untypeset MathJax delimiters or MathJax is loading/injected, failing on `"error"`.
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
 * Detects Anki-standard MathJax delimiters (`\(...\)`, `\[...\]`, `\begin{env}...\end{env}`)
 * in visible text, ignoring `$`/`$$` currency symbols, escaped backslashes, and empty delimiters.
 */
export function textContainsMathJaxDelimiters(text: string): boolean {
  const isEscaped = (index: number): boolean => {
    let backslashes = 0;
    for (let j = index - 1; j >= 0 && text[j] === "\\"; j -= 1) {
      backslashes += 1;
    }
    return backslashes % 2 === 1;
  };
  const findUnescaped = (seq: string, from: number): number => {
    let pos = text.indexOf(seq, from);
    while (pos !== -1) {
      if (!isEscaped(pos)) return pos;
      pos = text.indexOf(seq, pos + 1);
    }
    return -1;
  };

  let i = 0;
  while (i < text.length) {
    const slash = text.indexOf("\\", i);
    if (slash === -1 || slash + 1 >= text.length) return false;
    if (isEscaped(slash)) {
      i = slash + 1;
      continue;
    }
    const next = text[slash + 1];
    if (next === "(" || next === "[") {
      const closeSeq = next === "(" ? "\\)" : "\\]";
      const close = findUnescaped(closeSeq, slash + 2);
      if (close !== -1) {
        if (text.slice(slash + 2, close).trim().length > 0) return true;
        i = close + 2;
        continue;
      }
    } else if (next === "b" && text.startsWith("\\begin{", slash)) {
      const match = /^\\begin\{([A-Za-z*]+)\}/.exec(text.slice(slash));
      const envName = match?.[1];
      if (envName && match && findUnescaped(`\\end{${envName}}`, slash + match[0].length) !== -1) {
        return true;
      }
    }
    i = slash + 2;
  }
  return false;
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
    await target.evaluate(decodeImagesInNode as () => Promise<void>);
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

interface QaRenderSnapshot {
  readonly hasContent: boolean;
  readonly qaHeight: number;
  readonly hasUntypesetMath: boolean;
}

interface CardSandboxMetrics {
  readonly contentHeight: number;
  readonly boxHeight: number;
  readonly qaHeight: number;
  readonly hasContent: boolean;
  readonly hasUntypesetMath: boolean;
}

/**
 * Self-contained DOM probe executed inside the opaque CardStage iframe (`#qa`).
 * Checks that `renderFront`/`revealBack` has populated `#qa` with non-zero height and whether any
 * visible text outside MathJax-skipped tags still contains untypeset MathJax delimiters.
 */
function inspectQaRenderState(el: Element): QaRenderSnapshot {
  const hasContent =
    el.childNodes.length > 0 &&
    ((el.textContent ?? "").trim().length > 0 ||
      el.querySelector("img, svg, canvas, video, input, button, hr, table, mjx-container") !==
        null);
  const qaHeight = Math.ceil(el.getBoundingClientRect().height);

  const skipTags = new Set([
    "SCRIPT",
    "NOSCRIPT",
    "STYLE",
    "TEXTAREA",
    "PRE",
    "CODE",
    "ANNOTATION",
    "ANNOTATION-XML",
    "MJX-CONTAINER",
  ]);

  const chunks: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      if (node.nodeValue) chunks.push(node.nodeValue);
      return;
    }
    if (node.nodeType !== 1) return;
    const elem = node as Element;
    if (skipTags.has(elem.tagName.toUpperCase())) return;
    for (let i = 0; i < elem.childNodes.length; i += 1) {
      const child = elem.childNodes[i];
      if (child) walk(child);
    }
  };
  walk(el);

  const visibleText = chunks.join(" ");
  let hasUntypesetMath = false;
  if (visibleText.includes("\\")) {
    const isEscaped = (index: number): boolean => {
      let backslashes = 0;
      for (let j = index - 1; j >= 0 && visibleText[j] === "\\"; j -= 1) {
        backslashes += 1;
      }
      return backslashes % 2 === 1;
    };
    const findUnescaped = (seq: string, from: number): number => {
      let pos = visibleText.indexOf(seq, from);
      while (pos !== -1) {
        if (!isEscaped(pos)) return pos;
        pos = visibleText.indexOf(seq, pos + 1);
      }
      return -1;
    };

    let idx = 0;
    while (idx < visibleText.length) {
      const slash = visibleText.indexOf("\\", idx);
      if (slash === -1 || slash + 1 >= visibleText.length) break;
      if (isEscaped(slash)) {
        idx = slash + 1;
        continue;
      }
      const next = visibleText[slash + 1];
      if (next === "(" || next === "[") {
        const closeSeq = next === "(" ? "\\)" : "\\]";
        const close = findUnescaped(closeSeq, slash + 2);
        if (close !== -1) {
          if (visibleText.slice(slash + 2, close).trim().length > 0) {
            hasUntypesetMath = true;
            break;
          }
          idx = close + 2;
          continue;
        }
      } else if (next === "b" && visibleText.startsWith("\\begin{", slash)) {
        const match = /^\\begin\{([A-Za-z*]+)\}/.exec(visibleText.slice(slash));
        const envName = match?.[1];
        if (
          envName &&
          match &&
          findUnescaped(`\\end{${envName}}`, slash + match[0].length) !== -1
        ) {
          hasUntypesetMath = true;
          break;
        }
      }
      idx = slash + 2;
    }
  }

  return { hasContent, qaHeight, hasUntypesetMath };
}

/**
 * Waits for an OpenStudy opaque `<iframe sandbox="allow-scripts">` CardStage (ADR-0010) to finish
 * mounting rendered content, typesetting MathJax SVGs (when applicable), loading fonts/images
 * inside the frame, and settling its `ResizeObserver`-driven height before a visual snapshot.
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

  // Wait for expected side, rendered #qa content, positive height, and MathJax settlement.
  while (true) {
    const side = await iframe.getAttribute("data-side");
    const contentHeight = Number(await iframe.getAttribute("data-content-height"));
    const mathState = await frameHtml.getAttribute("data-openstudy-mathjax");
    const hasMathScript = (await mathScript.count()) > 0;
    const qaSnapshot = await qa.evaluate(inspectQaRenderState);

    if (expectMathJax !== false && mathState === "error") {
      throw new Error("CardStage MathJax rendering failed (data-openstudy-mathjax=error)");
    }

    const sideReady = !options.expectSide || side === options.expectSide;
    const contentReady = qaSnapshot.hasContent && qaSnapshot.qaHeight > 0;
    const heightReady = Number.isFinite(contentHeight) && contentHeight > 0;
    const mathReady =
      expectMathJax === false
        ? true
        : expectMathJax === true
          ? mathState === "ready" && !qaSnapshot.hasUntypesetMath
          : mathState !== "loading" &&
            !qaSnapshot.hasUntypesetMath &&
            (!hasMathScript || mathState === "ready");

    if (sideReady && contentReady && heightReady && mathReady) {
      break;
    }

    if (Date.now() >= deadline) {
      throw new Error(
        `Timed out waiting for CardStage iframe readiness (side=${String(side)}, hasContent=${String(qaSnapshot.hasContent)}, qaHeight=${String(qaSnapshot.qaHeight)}, contentHeight=${String(contentHeight)}, mathJax=${String(mathState)}, hasUntypesetMath=${String(qaSnapshot.hasUntypesetMath)})`,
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
      const qaSnapshot = await qa.evaluate(inspectQaRenderState);
      return {
        contentHeight: Number.isFinite(contentHeight) ? contentHeight : 0,
        boxHeight: box ? Math.ceil(box.height) : 0,
        qaHeight: qaSnapshot.qaHeight,
        hasContent: qaSnapshot.hasContent,
        hasUntypesetMath: qaSnapshot.hasUntypesetMath,
      };
    },
    (prev, curr) =>
      curr.contentHeight > 0 &&
      curr.boxHeight > 0 &&
      curr.qaHeight > 0 &&
      curr.hasContent &&
      (expectMathJax === false || !curr.hasUntypesetMath) &&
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
