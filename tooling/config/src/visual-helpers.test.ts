import { describe, expect, test } from "bun:test";
import type { FrameLocator, Locator, Page } from "@playwright/test";
import {
  DEFAULT_VISUAL_CLOCK_ISO,
  pinVisualClock,
  textContainsMathJaxDelimiters,
  waitForCardSandboxReady,
  waitForStableValue,
  waitForVisualReady,
} from "./visual-helpers";

interface FakeCardState {
  hostSide: string;
  renderedSide: string | null;
  contentHeight: number;
  boxHeight: number;
  hasContent: boolean;
  qaHeight: number;
  textSegments: readonly string[];
  mathState: string | null;
  mathScriptCount: number;
}

function makeFakeCardIframe(
  readState: () => FakeCardState,
  options?: {
    readonly onPoll?: () => void;
    readonly onHtmlEvaluate?: (renderedSide: string | null) => void;
  },
): Locator {
  const qaLocator = {
    waitFor: async () => {},
    evaluate: async () => {
      options?.onPoll?.();
      const state = readState();
      return {
        hasContent: state.hasContent,
        qaHeight: state.qaHeight,
        textSegments: [...state.textSegments],
      };
    },
  };
  const htmlLocator = {
    getAttribute: async (attr: string) => {
      const state = readState();
      if (attr === "data-openstudy-mathjax") return state.mathState;
      if (attr === "data-openstudy-side") return state.renderedSide;
      return null;
    },
    evaluate: async () => {
      options?.onHtmlEvaluate?.(readState().renderedSide);
    },
  };
  const mathScriptLocator = {
    count: async () => readState().mathScriptCount,
  };
  const frame = {
    locator: (selector: string) => {
      if (selector === "#qa") return qaLocator;
      if (selector === "html") return htmlLocator;
      if (selector === "script[data-openstudy-mathjax]") return mathScriptLocator;
      throw new Error(`Unexpected frame selector: ${selector}`);
    },
  } as unknown as FrameLocator;

  return {
    waitFor: async () => {},
    getAttribute: async (attr: string) => {
      const state = readState();
      if (attr === "sandbox") return "allow-scripts";
      if (attr === "data-side") return state.hostSide;
      if (attr === "data-content-height") return String(state.contentHeight);
      return null;
    },
    boundingBox: async () => {
      const state = readState();
      return { x: 0, y: 0, width: 600, height: state.boxHeight };
    },
    contentFrame: () => frame,
    page: () =>
      ({
        evaluate: async () => {},
      }) as unknown as Page,
  } as unknown as Locator;
}

describe("visual determinism helpers", () => {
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

  test("textContainsMathJaxDelimiters matches Anki MathJax syntax and ignores currency or escaped delimiters", () => {
    expect(textContainsMathJaxDelimiters("Energy is \\(E = mc^2\\).")).toBe(true);
    expect(textContainsMathJaxDelimiters("Display \\[\\int_0^1 x\\,dx\\]")).toBe(true);
    expect(textContainsMathJaxDelimiters("\\begin{align}a &= b\\end{align}")).toBe(true);
    expect(textContainsMathJaxDelimiters("Costs $5 and $$10 total.")).toBe(false);
    expect(textContainsMathJaxDelimiters("Escaped \\\\(not math\\\\) and empty \\(\\)")).toBe(
      false,
    );
  });

  test("waitForStableValue resolves once consecutive measurements stop changing for stableMs", async () => {
    const readings = [120, 180, 240, 240, 240];
    let index = 0;
    let now = 0;

    const settled = await waitForStableValue(
      async () => {
        const value = readings[Math.min(index, readings.length - 1)] ?? 240;
        index += 1;
        return value;
      },
      (a, b) => a === b,
      {
        stableMs: 100,
        pollIntervalMs: 50,
        timeoutMs: 1_000,
        now: () => now,
        sleep: async (ms) => {
          now += ms;
        },
      },
    );

    expect(settled).toBe(240);
    expect(index).toBe(5);
  });

  test("waitForStableValue throws when measurements never settle before timeout", async () => {
    let value = 100;
    let now = 0;

    await expect(
      waitForStableValue(
        async () => {
          value += 10;
          return value;
        },
        (a, b) => a === b,
        {
          stableMs: 100,
          pollIntervalMs: 50,
          timeoutMs: 150,
          now: () => now,
          sleep: async (ms) => {
            now += ms;
          },
        },
      ),
    ).rejects.toThrow("Timed out waiting for value to stabilize");
  });

  test("waitForCardSandboxReady waits for rendered #qa content and iframe data-openstudy-side during Front->Back reveal", async () => {
    let polls = 0;
    const htmlEvalSides: Array<string | null> = [];
    const iframe = makeFakeCardIframe(
      () => {
        // Host already flipped iframe[data-side]="back" synchronously, while iframe still shows Front
        // until revealBack completes on poll 3.
        const backRendered = polls >= 3;
        return {
          hostSide: "back",
          renderedSide: backRendered ? "back" : "front",
          contentHeight: backRendered ? 240 : 140,
          boxHeight: backRendered ? 240 : 140,
          hasContent: true,
          qaHeight: backRendered ? 240 : 140,
          textSegments: ["Start \\(", "end \\)"], // Split across a skipped tag: must NOT flag untypeset math.
          mathState: null,
          mathScriptCount: 0,
        };
      },
      {
        onPoll: () => {
          polls += 1;
        },
        onHtmlEvaluate: (side) => htmlEvalSides.push(side),
      },
    );

    await waitForCardSandboxReady(iframe, {
      stableMs: 10,
      pollIntervalMs: 5,
      timeoutMs: 1_000,
    });
    expect(polls).toBeGreaterThanOrEqual(3);
    // Fonts/images/rAF checks inside the iframe must only execute AFTER Back HTML is rendered.
    expect(htmlEvalSides.length).toBeGreaterThanOrEqual(3);
    expect(htmlEvalSides.every((side) => side === "back")).toBe(true);
  });

  test("waitForCardSandboxReady waits for non-empty #qa content even when minHeight initializes data-content-height", async () => {
    let polls = 0;
    const iframe = makeFakeCardIframe(
      () => {
        const rendered = polls >= 3;
        return {
          hostSide: "front",
          renderedSide: rendered ? "front" : null,
          contentHeight: rendered ? 180 : 140,
          boxHeight: rendered ? 180 : 140,
          hasContent: rendered,
          qaHeight: rendered ? 180 : 0,
          textSegments: rendered ? ["Capital of Japan"] : [],
          mathState: null,
          mathScriptCount: 0,
        };
      },
      {
        onPoll: () => {
          polls += 1;
        },
      },
    );

    await waitForCardSandboxReady(iframe, {
      expectSide: "front",
      stableMs: 10,
      pollIntervalMs: 5,
      timeoutMs: 1_000,
    });
    expect(polls).toBeGreaterThanOrEqual(3);
  });

  test("waitForCardSandboxReady auto mode waits through async MathJax fetch and Front->Back re-typeset, and fails fast on error", async () => {
    // 1. Initial math card: before /mathjax/tex-svg-full.js finishes fetching, mathState is null and script count is 0.
    let initialStep = 0;
    const asyncFetchIframe = makeFakeCardIframe(
      () => {
        if (initialStep <= 2) {
          return {
            hostSide: "front",
            renderedSide: "front",
            contentHeight: 160,
            boxHeight: 160,
            hasContent: true,
            qaHeight: 120,
            textSegments: ["Inline \\(E=mc^2\\)"],
            mathState: null,
            mathScriptCount: 0,
          };
        }
        if (initialStep === 3) {
          return {
            hostSide: "front",
            renderedSide: "front",
            contentHeight: 160,
            boxHeight: 160,
            hasContent: true,
            qaHeight: 120,
            textSegments: ["Inline \\(E=mc^2\\)"],
            mathState: "loading",
            mathScriptCount: 1,
          };
        }
        return {
          hostSide: "front",
          renderedSide: "front",
          contentHeight: 220,
          boxHeight: 220,
          hasContent: true,
          qaHeight: 220,
          textSegments: ["Inline "],
          mathState: "ready",
          mathScriptCount: 1,
        };
      },
      {
        onPoll: () => {
          initialStep += 1;
        },
      },
    );

    await waitForCardSandboxReady(asyncFetchIframe, {
      expectSide: "front",
      expectMathJax: "auto",
      stableMs: 10,
      pollIntervalMs: 5,
      timeoutMs: 1_000,
    });
    expect(initialStep).toBeGreaterThanOrEqual(4);

    // 2. Front->Back transition: data-openstudy-mathjax stays "ready" from Front while Back is still typesetting.
    let backStep = 0;
    const backTypesetIframe = makeFakeCardIframe(
      () => {
        const typesetDone = backStep >= 3;
        return {
          hostSide: "back",
          renderedSide: "back",
          contentHeight: typesetDone ? 260 : 210,
          boxHeight: typesetDone ? 260 : 210,
          hasContent: true,
          qaHeight: typesetDone ? 260 : 210,
          textSegments: typesetDone ? ["Answer "] : ["Answer \\[a^2 + b^2 = c^2\\]"],
          mathState: "ready",
          mathScriptCount: 1,
        };
      },
      {
        onPoll: () => {
          backStep += 1;
        },
      },
    );

    await waitForCardSandboxReady(backTypesetIframe, {
      expectSide: "back",
      expectMathJax: "auto",
      stableMs: 10,
      pollIntervalMs: 5,
      timeoutMs: 1_000,
    });
    expect(backStep).toBeGreaterThanOrEqual(3);

    // 3. MathJax error fails fast.
    const errorIframe = makeFakeCardIframe(() => ({
      hostSide: "front",
      renderedSide: "front",
      contentHeight: 180,
      boxHeight: 180,
      hasContent: true,
      qaHeight: 180,
      textSegments: ["\\(x\\)"],
      mathState: "error",
      mathScriptCount: 1,
    }));

    await expect(
      waitForCardSandboxReady(errorIframe, {
        expectMathJax: "auto",
        stableMs: 10,
        pollIntervalMs: 5,
        timeoutMs: 500,
      }),
    ).rejects.toThrow("MathJax");
  });

  test("waitForVisualReady checks fonts, images, visible card iframes, and animation frames", async () => {
    const events: string[] = [];
    const fakeIframe = {
      isVisible: async () => false,
    };
    const fakePage = {
      evaluate: async (_fn: unknown, arg?: unknown) => {
        if (typeof arg === "number") {
          events.push(`raf:${arg}`);
        } else {
          events.push("eval");
        }
      },
      locator: (selector: string) => {
        events.push(`locator:${selector}`);
        return {
          count: async () => 1,
          nth: () => fakeIframe,
        };
      },
    } as unknown as Page;

    await waitForVisualReady(fakePage, { animationFrames: 3 });

    expect(events).toEqual(["eval", "eval", 'locator:iframe[sandbox="allow-scripts"]', "raf:3"]);
  });
});
