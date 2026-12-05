import { describe, expect, test } from "bun:test";
import {
  computeVisualViewportMetrics,
  subscribeVisualViewportMetrics,
  type VisualViewportMetrics,
  type VisualViewportWindowLike,
} from "./visual-viewport";

describe("visualViewport keyboard tracking helper", () => {
  test("computes keyboard inset and open state from layout and visualViewport heights", () => {
    expect(
      computeVisualViewportMetrics({
        layoutHeight: 844,
        viewportHeight: 844,
        offsetTop: 0,
      }),
    ).toEqual({
      viewportHeight: 844,
      offsetTop: 0,
      keyboardInsetPx: 0,
      keyboardOpen: false,
    });

    // Small mobile URL bar delta (< 80px) does not count as software keyboard open
    expect(
      computeVisualViewportMetrics({
        layoutHeight: 844,
        viewportHeight: 790,
        offsetTop: 0,
      }),
    ).toEqual({
      viewportHeight: 790,
      offsetTop: 0,
      keyboardInsetPx: 54,
      keyboardOpen: false,
    });

    // Simulated software keyboard shrinking visualViewport to 460px
    expect(
      computeVisualViewportMetrics({
        layoutHeight: 844,
        viewportHeight: 460,
        offsetTop: 0,
      }),
    ).toEqual({
      viewportHeight: 460,
      offsetTop: 0,
      keyboardInsetPx: 384,
      keyboardOpen: true,
    });

    // Accounts for non-zero offsetTop when iOS scrolls the visual viewport
    expect(
      computeVisualViewportMetrics({
        layoutHeight: 844,
        viewportHeight: 460,
        offsetTop: 24,
      }),
    ).toEqual({
      viewportHeight: 460,
      offsetTop: 24,
      keyboardInsetPx: 360,
      keyboardOpen: true,
    });
  });

  test("subscribes to visualViewport resize/scroll and window resize and cleans up listeners", () => {
    const vvListeners = new Map<string, Set<() => void>>();
    const winListeners = new Map<string, Set<() => void>>();
    const innerHeight = 844;
    let vvHeight = 844;
    let vvOffsetTop = 0;

    const fakeWin: VisualViewportWindowLike = {
      get innerHeight() {
        return innerHeight;
      },
      visualViewport: {
        get height() {
          return vvHeight;
        },
        get offsetTop() {
          return vvOffsetTop;
        },
        addEventListener(type: "resize" | "scroll", listener: () => void) {
          let set = vvListeners.get(type);
          if (!set) {
            set = new Set();
            vvListeners.set(type, set);
          }
          set.add(listener);
        },
        removeEventListener(type: "resize" | "scroll", listener: () => void) {
          vvListeners.get(type)?.delete(listener);
        },
      },
      addEventListener(type: "resize", listener: () => void) {
        let set = winListeners.get(type);
        if (!set) {
          set = new Set();
          winListeners.set(type, set);
        }
        set.add(listener);
      },
      removeEventListener(type: "resize", listener: () => void) {
        winListeners.get(type)?.delete(listener);
      },
    };

    const snapshots: VisualViewportMetrics[] = [];
    const unsubscribe = subscribeVisualViewportMetrics(
      (metrics) => snapshots.push(metrics),
      fakeWin,
    );

    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]?.keyboardOpen).toBe(false);

    // Simulate keyboard opening via visualViewport resize
    vvHeight = 440;
    vvOffsetTop = 10;
    for (const fn of vvListeners.get("resize") ?? []) {
      fn();
    }
    expect(snapshots[snapshots.length - 1]).toEqual({
      viewportHeight: 440,
      offsetTop: 10,
      keyboardInsetPx: 394,
      keyboardOpen: true,
    });

    // Simulate keyboard closing
    vvHeight = 844;
    vvOffsetTop = 0;
    for (const fn of vvListeners.get("resize") ?? []) {
      fn();
    }
    expect(snapshots[snapshots.length - 1]?.keyboardOpen).toBe(false);
    expect(snapshots[snapshots.length - 1]?.keyboardInsetPx).toBe(0);

    // Unsubscribe cleans up all listeners
    unsubscribe();
    expect(vvListeners.get("resize")?.size ?? 0).toBe(0);
    expect(vvListeners.get("scroll")?.size ?? 0).toBe(0);
    expect(winListeners.get("resize")?.size ?? 0).toBe(0);
  });

  test("degrades cleanly when visualViewport is unavailable", () => {
    const fakeWin: VisualViewportWindowLike = {
      innerHeight: 800,
      visualViewport: null,
      addEventListener() {},
      removeEventListener() {},
    };
    const snapshots: VisualViewportMetrics[] = [];
    const unsubscribe = subscribeVisualViewportMetrics(
      (metrics) => snapshots.push(metrics),
      fakeWin,
    );
    expect(snapshots).toEqual([
      {
        viewportHeight: 800,
        offsetTop: 0,
        keyboardInsetPx: 0,
        keyboardOpen: false,
      },
    ]);
    unsubscribe();
  });
});
