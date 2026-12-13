import { describe, expect, test } from "bun:test";
import type { FrameLocator, Locator, Page } from "@playwright/test";
import {
  DEFAULT_VISUAL_CLOCK_ISO,
  pinVisualClock,
  waitForCardSandboxReady,
  waitForStableValue,
  waitForVisualReady,
} from "./visual-helpers";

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

  test("waitForCardSandboxReady waits for MathJax ready and fails fast on MathJax error", async () => {
    let mathJaxState: string | null = "loading";
    let pollCount = 0;

    const makeFakeIframe = (getMathState: () => string | null) => {
      const qaLocator = {
        waitFor: async () => {},
        evaluate: async () => 220,
      };
      const htmlLocator = {
        getAttribute: async (attr: string) =>
          attr === "data-openstudy-mathjax" ? getMathState() : null,
        evaluate: async () => {},
      };
      const mathScriptLocator = {
        count: async () => 1,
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
          if (attr === "sandbox") return "allow-scripts";
          if (attr === "data-side") return "front";
          if (attr === "data-content-height") return "220";
          return null;
        },
        boundingBox: async () => ({ x: 0, y: 0, width: 600, height: 220 }),
        contentFrame: () => frame,
        page: () =>
          ({
            evaluate: async () => {},
          }) as unknown as Page,
      } as unknown as Locator;
    };

    const readyIframe = makeFakeIframe(() => {
      pollCount += 1;
      if (pollCount >= 2) {
        mathJaxState = "ready";
      }
      return mathJaxState;
    });

    await waitForCardSandboxReady(readyIframe, {
      expectSide: "front",
      expectMathJax: true,
      stableMs: 10,
      pollIntervalMs: 5,
      timeoutMs: 1_000,
    });
    expect(pollCount).toBeGreaterThanOrEqual(2);

    const errorIframe = makeFakeIframe(() => "error");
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
