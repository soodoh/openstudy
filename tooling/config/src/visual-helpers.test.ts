import { describe, expect, test } from "bun:test";
import type { FrameLocator, Locator, Page } from "@playwright/test";
import * as visualModule from "./visual-helpers";
import {
  DEFAULT_VISUAL_CLOCK_ISO,
  pinVisualClock,
  setVisualTheme,
  type VisualTheme,
  waitForImagesDecoded,
  waitForVisualReady,
} from "./visual-helpers";

interface FakeCardState {
  visible?: boolean;
  sandbox?: string | null;
  hostSide: string;
  renderedSide: string | null;
  contentHeight: number;
  boxHeight: number;
  hasContent: boolean;
  qaHeight: number;
  mathState: string | null;
  hasCardBody?: boolean;
  hasNightMode: boolean;
  imagesComplete?: boolean;
  fontsLoaded?: boolean;
}

class FakeHTMLElement {
  blurred = false;
  blur(): void {
    this.blurred = true;
    this.onBlur?.();
  }
  onBlur?: () => void;
}

class FakeHTMLImageElement {
  src: string;
  complete: boolean;
  naturalWidth: number;
  decoded = false;

  constructor(options: { src: string; complete: boolean; naturalWidth?: number }) {
    this.src = options.src;
    this.complete = options.complete;
    this.naturalWidth = options.naturalWidth ?? 16;
  }

  getAttribute(name: string): string | null {
    return name === "src" ? this.src : null;
  }

  get currentSrc(): string {
    return this.src;
  }

  async decode(): Promise<void> {
    this.decoded = true;
  }
}

interface FakeDomGlobals {
  document: unknown;
  window: unknown;
  requestAnimationFrame: (cb: () => void) => number;
  HTMLElement: typeof FakeHTMLElement;
  HTMLImageElement: typeof FakeHTMLImageElement;
}

async function withFakeBrowserGlobals<T>(
  globals: FakeDomGlobals,
  run: () => Promise<T> | T,
): Promise<T> {
  const g = globalThis as Record<string, unknown>;
  const keys = Object.keys(globals) as Array<keyof FakeDomGlobals>;
  const previous = new Map<string, unknown>();
  for (const key of keys) {
    previous.set(key, g[key]);
    g[key] = globals[key];
  }
  try {
    return await run();
  } finally {
    for (const key of keys) {
      const prev = previous.get(key);
      if (prev === undefined) {
        delete g[key];
      } else {
        g[key] = prev;
      }
    }
  }
}

interface FakePageHarnessOptions {
  hostTheme?: {
    resolvedTheme: VisualTheme | null;
    hasDarkClass: boolean;
  };
  onEmulateMedia?: (colorScheme: VisualTheme) => void;
  cards?: Array<{
    readState: () => FakeCardState;
    onPoll?: () => void;
    onQaWaitFor?: (opts?: { state?: string; timeout?: number }) => void | Promise<void>;
    onHtmlEvaluate?: (opts?: { timeout?: number }) => void | Promise<void>;
  }>;
  events?: string[];
}

function makeFakePage(options: FakePageHarnessOptions = {}): {
  page: Page;
  events: string[];
  hostTheme: { resolvedTheme: VisualTheme | null; hasDarkClass: boolean };
} {
  const events = options.events ?? [];
  const hostTheme = options.hostTheme ?? { resolvedTheme: "light", hasDarkClass: false };

  const makeHostGlobals = (): FakeDomGlobals => {
    const activeEl = new FakeHTMLElement();
    activeEl.onBlur = () => events.push("host:blur");
    const hostDoc = {
      fonts: {
        status: "loaded",
        get ready() {
          return Promise.resolve().then(() => {
            events.push("host:fonts");
          });
        },
      },
      documentElement: {
        getAttribute: (name: string) =>
          name === "data-resolved-theme" ? hostTheme.resolvedTheme : null,
        classList: {
          contains: (cls: string) => cls === "dark" && hostTheme.hasDarkClass,
        },
      },
      activeElement: activeEl,
      querySelectorAll: (selector: string) => {
        if (selector === "img") {
          events.push("host:images");
          return [];
        }
        return [];
      },
    };
    const hostWin = {
      getSelection: () => ({
        removeAllRanges: () => {
          events.push("host:clearSelection");
        },
      }),
      scrollTo: (x: number, y: number) => {
        events.push(`host:scrollTo(${x},${y})`);
      },
    };
    return {
      document: hostDoc,
      window: hostWin,
      requestAnimationFrame: (cb) => {
        events.push("host:raf");
        cb();
        return 1;
      },
      HTMLElement: FakeHTMLElement,
      HTMLImageElement: FakeHTMLImageElement,
    };
  };

  const makeFrameGlobals = (readState: () => FakeCardState, cardIndex: number): FakeDomGlobals => {
    const state = readState();
    const activeEl = new FakeHTMLElement();
    activeEl.onBlur = () => events.push(`iframe[${cardIndex}]:blur`);
    const qaNode = {
      childNodes: state.hasContent ? [{}] : [],
      textContent: state.hasContent ? "Card text" : "",
      querySelector: () => null,
      getBoundingClientRect: () => ({ height: state.qaHeight }),
    };
    const imgList =
      state.imagesComplete === false
        ? [new FakeHTMLImageElement({ src: "blob:card-img", complete: false })]
        : [new FakeHTMLImageElement({ src: "blob:card-img", complete: true })];
    const htmlElement = {
      getAttribute: (name: string) => {
        if (name === "data-openstudy-side") return state.renderedSide;
        if (name === "data-openstudy-mathjax") return state.mathState;
        return null;
      },
      querySelectorAll: (selector: string) => {
        if (selector === "img") {
          events.push(`iframe[${cardIndex}]:images(${state.renderedSide})`);
          return imgList;
        }
        return [];
      },
    };
    const frameDoc = {
      fonts: {
        status: state.fontsLoaded === false ? "loading" : "loaded",
        get ready() {
          return Promise.resolve().then(() => {
            events.push(`iframe[${cardIndex}]:fonts(${state.renderedSide})`);
          });
        },
      },
      documentElement: htmlElement,
      body: {
        classList: {
          contains: (cls: string) => {
            if (cls === "card") return state.hasCardBody !== false;
            if (cls === "nightMode") return state.hasNightMode;
            return false;
          },
        },
      },
      getElementById: (id: string) => (id === "qa" ? qaNode : null),
      activeElement: activeEl,
      querySelectorAll: (selector: string) => (selector === "img" ? imgList : []),
    };
    const frameWin = {
      getSelection: () => ({
        removeAllRanges: () => {
          events.push(`iframe[${cardIndex}]:clearSelection`);
        },
      }),
    };
    return {
      document: frameDoc,
      window: frameWin,
      requestAnimationFrame: (cb) => {
        events.push(`iframe[${cardIndex}]:raf(${state.renderedSide})`);
        cb();
        return 1;
      },
      HTMLElement: FakeHTMLElement,
      HTMLImageElement: FakeHTMLImageElement,
    };
  };

  let pageRef: Page;

  const cardLocators = (options.cards ?? []).map((card, cardIndex) => {
    const htmlLocator = {
      evaluate: async (
        fn: (el: unknown, arg?: unknown) => unknown,
        arg?: unknown,
        evalOpts?: { timeout?: number },
      ) => {
        await card.onHtmlEvaluate?.(evalOpts);
        card.onPoll?.();
        const globals = makeFrameGlobals(card.readState, cardIndex);
        const doc = globals.document as { documentElement: unknown };
        return withFakeBrowserGlobals(globals, () => fn(doc.documentElement, arg));
      },
    };
    const qaLocator = {
      waitFor: async (waitOpts?: { state?: string; timeout?: number }) => {
        await card.onQaWaitFor?.(waitOpts);
      },
    };
    const frame = {
      locator: (selector: string) => {
        if (selector === "#qa") return qaLocator;
        if (selector === "html") return htmlLocator;
        throw new Error(`Unexpected frame selector: ${selector}`);
      },
    } as unknown as FrameLocator;

    return {
      isVisible: async () => card.readState().visible !== false,
      waitFor: async () => {},
      getAttribute: async (attr: string) => {
        const state = card.readState();
        if (attr === "sandbox")
          return state.sandbox === undefined ? "allow-scripts" : state.sandbox;
        if (attr === "data-side") return state.hostSide;
        if (attr === "data-content-height") return String(state.contentHeight);
        return null;
      },
      boundingBox: async () => {
        const state = card.readState();
        return { x: 0, y: 0, width: 600, height: state.boxHeight };
      },
      contentFrame: () => frame,
      page: () => pageRef,
    } as unknown as Locator;
  });

  pageRef = {
    goto: async () => null,
    mouse: {
      move: async (x: number, y: number) => {
        events.push(`mouse:move(${x},${y})`);
      },
    },
    emulateMedia: async ({ colorScheme }: { colorScheme?: VisualTheme }) => {
      events.push(`emulateMedia:${String(colorScheme)}`);
      if (colorScheme) {
        options.onEmulateMedia?.(colorScheme);
      }
    },
    evaluate: async (fn: (arg?: unknown) => unknown, arg?: unknown) => {
      const globals = makeHostGlobals();
      return withFakeBrowserGlobals(globals, () => fn(arg));
    },
    locator: (selector: string) => {
      if (selector !== 'iframe[sandbox="allow-scripts"]') {
        throw new Error(`Unexpected page selector: ${selector}`);
      }
      return {
        count: async () => cardLocators.length,
        nth: (index: number) => cardLocators[index],
      };
    },
  } as unknown as Page;

  return { page: pageRef, events, hostTheme };
}

describe("@openstudy/config/visual interface", () => {
  test("exports only the 4 caller-facing helpers plus DEFAULT_VISUAL_CLOCK_ISO", () => {
    expect(Object.keys(visualModule).sort()).toEqual([
      "DEFAULT_VISUAL_CLOCK_ISO",
      "pinVisualClock",
      "setVisualTheme",
      "waitForImagesDecoded",
      "waitForVisualReady",
    ]);
  });

  test("pinVisualClock pins page.clock to the default or custom UTC timestamp", async () => {
    const fixedTimes: Array<Date | number | string> = [];
    const fakePage = {
      clock: {
        setFixedTime: async (time: Date | number | string) => {
          fixedTimes.push(time);
        },
      },
    } as unknown as Page;

    await pinVisualClock(fakePage);
    await pinVisualClock(fakePage, "2026-06-01T00:00:00.000Z");

    expect(fixedTimes).toEqual([DEFAULT_VISUAL_CLOCK_ISO, "2026-06-01T00:00:00.000Z"]);
  });

  test("waitForVisualReady waits through Front->Back side flip, #qa content, MathJax loading->ready, .nightMode parity, and height stability before flushing iframe fonts/images/rAFs", async () => {
    let pollCount = 0;
    const { page, events } = makeFakePage({
      hostTheme: { resolvedTheme: "dark", hasDarkClass: true },
      cards: [
        {
          onPoll: () => {
            pollCount += 1;
          },
          readState: () => {
            // Poll 1: still on Front (stale before revealBack)
            if (pollCount <= 1) {
              return {
                hostSide: "back",
                renderedSide: "front",
                contentHeight: 140,
                boxHeight: 140,
                hasContent: true,
                qaHeight: 140,
                mathState: "ready",
                hasNightMode: false,
              };
            }
            // Poll 2: Back HTML rendered with empty #qa height / MathJax loading / light mode not yet synced
            if (pollCount === 2) {
              return {
                hostSide: "back",
                renderedSide: "back",
                contentHeight: 180,
                boxHeight: 180,
                hasContent: false,
                qaHeight: 0,
                mathState: "loading",
                hasNightMode: false,
              };
            }
            // Poll 3: Back HTML has content, still loading MathJax and syncing nightMode
            if (pollCount === 3) {
              return {
                hostSide: "back",
                renderedSide: "back",
                contentHeight: 200,
                boxHeight: 200,
                hasContent: true,
                qaHeight: 200,
                mathState: "loading",
                hasNightMode: false,
              };
            }
            // Poll 4: MathJax ready and nightMode synced, but ResizeObserver height still growing
            if (pollCount === 4) {
              return {
                hostSide: "back",
                renderedSide: "back",
                contentHeight: 220,
                boxHeight: 220,
                hasContent: true,
                qaHeight: 220,
                mathState: "ready",
                hasNightMode: true,
              };
            }
            // Poll 5+: settled at final height 260
            return {
              hostSide: "back",
              renderedSide: "back",
              contentHeight: 260,
              boxHeight: 260,
              hasContent: true,
              qaHeight: 260,
              mathState: "ready",
              hasNightMode: true,
            };
          },
        },
      ],
    });

    await waitForVisualReady(page, {
      cardSandbox: {
        expectSide: "back",
        expectMathJax: "auto",
        stableMs: 10,
        pollIntervalMs: 5,
        timeoutMs: 1_000,
      },
    });

    expect(pollCount).toBeGreaterThanOrEqual(6);
    // Iframe font/image/rAF flush must only execute AFTER Back HTML is rendered and stabilized.
    expect(events).toContain("iframe[0]:fonts(back)");
    expect(events).toContain("iframe[0]:images(back)");
    expect(events.filter((e) => e === "iframe[0]:raf(back)")).toHaveLength(2);
    expect(events.some((e) => e.includes("(front)"))).toBe(false);
    // Without settleInteraction, no pointer move, blur, or scroll occurs.
    expect(events.some((e) => e.startsWith("mouse:"))).toBe(false);
    expect(events.some((e) => e.includes("blur"))).toBe(false);
    expect(events.some((e) => e.includes("scrollTo"))).toBe(false);
  });

  test("waitForVisualReady fails fast on data-openstudy-mathjax=error", async () => {
    let pollCount = 0;
    const { page } = makeFakePage({
      cards: [
        {
          onPoll: () => {
            pollCount += 1;
          },
          readState: () => ({
            hostSide: "front",
            renderedSide: "front",
            contentHeight: 180,
            boxHeight: 180,
            hasContent: true,
            qaHeight: 180,
            mathState: "error",
            hasNightMode: false,
          }),
        },
      ],
    });

    await expect(
      waitForVisualReady(page, {
        cardSandbox: {
          expectMathJax: "auto",
          stableMs: 50,
          pollIntervalMs: 10,
          timeoutMs: 2_000,
        },
      }),
    ).rejects.toThrow("MathJax");
    expect(pollCount).toBe(1);
  });

  test("waitForVisualReady executes settleInteraction strictly after card settlement and before final host rAFs", async () => {
    const { page, events } = makeFakePage({
      cards: [
        {
          readState: () => ({
            hostSide: "front",
            renderedSide: "front",
            contentHeight: 180,
            boxHeight: 180,
            hasContent: true,
            qaHeight: 180,
            mathState: null,
            hasNightMode: false,
          }),
        },
      ],
    });

    await waitForVisualReady(page, {
      cardSandbox: {
        expectSide: "front",
        stableMs: 10,
        pollIntervalMs: 5,
        timeoutMs: 1_000,
      },
      settleInteraction: true,
      animationFrames: 2,
    });

    const cardSettleDoneIndex = events.indexOf("iframe[0]:images(front)");
    const pointerMoveIndex = events.indexOf("mouse:move(0,0)");
    const hostClearSelIndex = events.indexOf("host:clearSelection");
    const hostBlurIndex = events.indexOf("host:blur");
    const hostScrollIndex = events.indexOf("host:scrollTo(0,0)");
    const iframeClearSelIndex = events.indexOf("iframe[0]:clearSelection");
    const iframeBlurIndex = events.indexOf("iframe[0]:blur");
    const firstHostRafIndex = events.indexOf("host:raf");
    const lastIframeRafIndex = events.lastIndexOf("iframe[0]:raf(front)");

    expect(cardSettleDoneIndex).toBeGreaterThan(-1);
    expect(pointerMoveIndex).toBeGreaterThan(cardSettleDoneIndex);
    expect(hostClearSelIndex).toBeGreaterThan(pointerMoveIndex);
    expect(hostBlurIndex).toBeGreaterThan(hostClearSelIndex);
    expect(hostScrollIndex).toBeGreaterThan(hostBlurIndex);
    expect(iframeClearSelIndex).toBeGreaterThan(hostScrollIndex);
    expect(iframeBlurIndex).toBeGreaterThan(iframeClearSelIndex);
    expect(lastIframeRafIndex).toBeGreaterThan(iframeBlurIndex);
    expect(firstHostRafIndex).toBeGreaterThan(lastIframeRafIndex);
    expect(events.filter((e) => e === "host:raf")).toHaveLength(2);
  });

  test("waitForVisualReady supports initial MathJax loading->ready on Front and selective settleInteraction options", async () => {
    let polls = 0;
    const { page, events } = makeFakePage({
      hostTheme: { resolvedTheme: "light", hasDarkClass: false },
      cards: [
        {
          onPoll: () => {
            polls += 1;
          },
          readState: () => ({
            hostSide: "front",
            renderedSide: "front",
            contentHeight: polls >= 3 ? 210 : 160,
            boxHeight: polls >= 3 ? 210 : 160,
            hasContent: true,
            qaHeight: polls >= 3 ? 210 : 160,
            mathState: polls >= 3 ? "ready" : "loading",
            hasNightMode: false,
          }),
        },
      ],
    });

    await waitForVisualReady(page, {
      cardSandbox: {
        expectSide: "front",
        expectMathJax: true,
        stableMs: 10,
        pollIntervalMs: 5,
        timeoutMs: 1_000,
      },
      settleInteraction: {
        clearPointer: true,
        clearFocus: false,
        resetScroll: false,
      },
    });

    expect(polls).toBeGreaterThanOrEqual(4);
    expect(events).toContain("mouse:move(0,0)");
    expect(events).not.toContain("host:blur");
    expect(events).not.toContain("host:scrollTo(0,0)");
    expect(events).not.toContain("iframe[0]:blur");
  });

  test("setVisualTheme emulates colorScheme, waits for host + visible card iframe .nightMode parity, and times out descriptively on mismatch", async () => {
    let darkSyncPolls = 0;
    let iframeNightMode = false;
    const hostTheme: { resolvedTheme: VisualTheme | null; hasDarkClass: boolean } = {
      resolvedTheme: "light",
      hasDarkClass: false,
    };

    const { page, events } = makeFakePage({
      hostTheme,
      onEmulateMedia: (colorScheme) => {
        // Host updates asynchronously on next poll; iframe updates one poll later
        if (colorScheme === "dark") {
          setTimeout(() => {
            hostTheme.resolvedTheme = "dark";
            hostTheme.hasDarkClass = true;
          }, 5);
        } else {
          hostTheme.resolvedTheme = "light";
          hostTheme.hasDarkClass = false;
          iframeNightMode = false;
        }
      },
      cards: [
        {
          onPoll: () => {
            if (hostTheme.hasDarkClass) {
              darkSyncPolls += 1;
              if (darkSyncPolls >= 2) {
                iframeNightMode = true;
              }
            }
          },
          readState: () => ({
            hostSide: "front",
            renderedSide: "front",
            contentHeight: 160,
            boxHeight: 160,
            hasContent: true,
            qaHeight: 160,
            mathState: null,
            hasNightMode: iframeNightMode,
          }),
        },
      ],
    });

    await setVisualTheme(page, "dark", { timeoutMs: 1_000, pollIntervalMs: 5 });
    expect(events[0]).toBe("emulateMedia:dark");
    expect(hostTheme).toEqual({ resolvedTheme: "dark", hasDarkClass: true });
    expect(iframeNightMode).toBe(true);

    // Host timeout failure gives a descriptive error
    const stuckHost = makeFakePage({
      hostTheme: { resolvedTheme: "light", hasDarkClass: false },
    });
    await expect(
      setVisualTheme(stuckHost.page, "dark", { timeoutMs: 30, pollIntervalMs: 5 }),
    ).rejects.toThrow(/host theme "dark"/);

    // Iframe .nightMode timeout failure gives a descriptive error
    const stuckIframe = makeFakePage({
      hostTheme: { resolvedTheme: "dark", hasDarkClass: true },
      cards: [
        {
          readState: () => ({
            hostSide: "front",
            renderedSide: "front",
            contentHeight: 160,
            boxHeight: 160,
            hasContent: true,
            qaHeight: 160,
            mathState: null,
            hasNightMode: false,
          }),
        },
      ],
    });
    await expect(
      setVisualTheme(stuckIframe.page, "dark", { timeoutMs: 30, pollIntervalMs: 5 }),
    ).rejects.toThrow(/nightMode/);

    // Skipping card iframes succeeds even when iframe would mismatch
    await setVisualTheme(stuckIframe.page, "dark", {
      waitForCardIframes: false,
      timeoutMs: 100,
      pollIntervalMs: 5,
    });
  });

  test("setVisualTheme retries through iframe srcdoc navigation errors and bounds locator timeouts with descriptive errors", async () => {
    let navAttempts = 0;
    const observedQaTimeouts: number[] = [];
    const observedEvalTimeouts: number[] = [];

    const navRace = makeFakePage({
      hostTheme: { resolvedTheme: "light", hasDarkClass: false },
      cards: [
        {
          onQaWaitFor: (opts) => {
            if (opts?.timeout !== undefined) observedQaTimeouts.push(opts.timeout);
          },
          onHtmlEvaluate: (opts) => {
            if (opts?.timeout !== undefined) observedEvalTimeouts.push(opts.timeout);
            navAttempts += 1;
            if (navAttempts <= 2) {
              throw new Error(
                "locator.evaluate: Execution context was destroyed, most likely because of a navigation",
              );
            }
          },
          readState: () => ({
            hostSide: "front",
            renderedSide: "front",
            contentHeight: 160,
            boxHeight: 160,
            hasContent: true,
            qaHeight: 160,
            mathState: null,
            hasNightMode: false,
          }),
        },
      ],
    });

    await setVisualTheme(navRace.page, "light", { timeoutMs: 500, pollIntervalMs: 5 });
    expect(navAttempts).toBe(3);
    expect(observedQaTimeouts.length).toBeGreaterThanOrEqual(3);
    expect(observedEvalTimeouts.length).toBe(3);
    expect(observedQaTimeouts.every((t) => t > 0 && t <= 500)).toBe(true);
    expect(observedEvalTimeouts.every((t) => t > 0 && t <= 500)).toBe(true);

    // Unattached iframe #qa timing out inside Playwright raises setVisualTheme's descriptive timeout error
    const unattachedQaTimeouts: number[] = [];
    const unattachedIframe = makeFakePage({
      hostTheme: { resolvedTheme: "dark", hasDarkClass: true },
      cards: [
        {
          onQaWaitFor: async (opts) => {
            if (opts?.timeout !== undefined) unattachedQaTimeouts.push(opts.timeout);
            await new Promise((resolve) => setTimeout(resolve, opts?.timeout ?? 5));
            const err = new Error(`locator.waitFor: Timeout ${String(opts?.timeout)}ms exceeded.`);
            err.name = "TimeoutError";
            throw err;
          },
          readState: () => ({
            hostSide: "front",
            renderedSide: null,
            contentHeight: 0,
            boxHeight: 0,
            hasContent: false,
            qaHeight: 0,
            mathState: null,
            hasNightMode: false,
          }),
        },
      ],
    });

    await expect(
      setVisualTheme(unattachedIframe.page, "dark", { timeoutMs: 30, pollIntervalMs: 5 }),
    ).rejects.toThrow(/CardStage iframe #0.*body\.card\.nightMode=true.*Timeout/);
    expect(unattachedQaTimeouts.length).toBeGreaterThanOrEqual(1);
    expect(unattachedQaTimeouts.every((t) => t > 0 && t <= 30)).toBe(true);
  });

  test("waitForImagesDecoded decodes loaded images in a locator subtree", async () => {
    const img = new FakeHTMLImageElement({ src: "data:image/png;base64,AA==", complete: true });
    const fakeLocator = {
      evaluate: async (fn: (root: unknown) => Promise<void>) => {
        const globals: FakeDomGlobals = {
          document: {},
          window: {},
          requestAnimationFrame: (cb) => {
            cb();
            return 1;
          },
          HTMLElement: FakeHTMLElement,
          HTMLImageElement: FakeHTMLImageElement,
        };
        await withFakeBrowserGlobals(globals, () =>
          fn({
            querySelectorAll: () => [img],
          }),
        );
      },
    } as unknown as Locator;

    await waitForImagesDecoded(fakeLocator);
    expect(img.decoded).toBe(true);
  });
});
