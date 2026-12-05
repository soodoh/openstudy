import { describe, expect, test } from "bun:test";
import {
  createScreenWakeLockController,
  type ScreenWakeLockDocumentLike,
  type ScreenWakeLockNavigatorLike,
  type ScreenWakeLockState,
  type WakeLockSentinelLike,
} from "./screen-wake-lock";

function createFakeEnvironment(initialVisibility: "visible" | "hidden" = "visible") {
  let visibilityState: "visible" | "hidden" = initialVisibility;
  const visibilityListeners = new Set<() => void>();

  const sentinels: Array<{
    released: boolean;
    releaseCalls: number;
    emitRelease: () => void;
  }> = [];

  let requestCalls = 0;
  let shouldReject = false;

  const navigatorLike: ScreenWakeLockNavigatorLike = {
    wakeLock: {
      async request(type: "screen"): Promise<WakeLockSentinelLike> {
        requestCalls += 1;
        if (type !== "screen") {
          throw new Error("Unexpected wakeLock type");
        }
        if (shouldReject) {
          throw new Error("NotAllowedError");
        }
        const releaseListeners = new Set<() => void>();
        const record = {
          released: false,
          releaseCalls: 0,
          emitRelease() {
            record.released = true;
            for (const listener of releaseListeners) {
              listener();
            }
          },
        };
        sentinels.push(record);

        return {
          get released() {
            return record.released;
          },
          async release() {
            record.releaseCalls += 1;
            if (!record.released) {
              record.emitRelease();
            }
          },
          addEventListener(eventType: "release", listener: () => void) {
            if (eventType === "release") {
              releaseListeners.add(listener);
            }
          },
          removeEventListener(eventType: "release", listener: () => void) {
            if (eventType === "release") {
              releaseListeners.delete(listener);
            }
          },
        };
      },
    },
  };

  const documentLike: ScreenWakeLockDocumentLike = {
    get visibilityState() {
      return visibilityState;
    },
    addEventListener(type: "visibilitychange", listener: () => void) {
      if (type === "visibilitychange") {
        visibilityListeners.add(listener);
      }
    },
    removeEventListener(type: "visibilitychange", listener: () => void) {
      if (type === "visibilitychange") {
        visibilityListeners.delete(listener);
      }
    },
  };

  return {
    navigatorLike,
    documentLike,
    sentinels,
    get requestCalls() {
      return requestCalls;
    },
    get listenerCount() {
      return visibilityListeners.size;
    },
    setReject(next: boolean) {
      shouldReject = next;
    },
    setVisibility(next: "visible" | "hidden") {
      visibilityState = next;
      for (const listener of visibilityListeners) {
        listener();
      }
    },
  };
}

describe("Screen Wake Lock controller", () => {
  test("acquires during active study, is idempotent, and releases cleanly on stop/dispose", async () => {
    const env = createFakeEnvironment("visible");
    const observedStates: ScreenWakeLockState[] = [];
    const controller = createScreenWakeLockController({
      navigatorLike: env.navigatorLike,
      documentLike: env.documentLike,
      onStateChange: (state) => observedStates.push(state),
    });

    expect(controller.state).toBe("idle");
    expect(await controller.start()).toBe(true);
    expect(controller.state).toBe("active");
    expect(env.requestCalls).toBe(1);
    expect(env.listenerCount).toBe(1);

    // Idempotent second start
    expect(await controller.start()).toBe(true);
    expect(env.requestCalls).toBe(1);

    // Stopping releases sentinel and detaches visibility listener
    await controller.stop();
    expect(controller.state).toBe("idle");
    expect(env.sentinels[0]?.releaseCalls).toBe(1);
    expect(env.sentinels[0]?.released).toBe(true);
    expect(env.listenerCount).toBe(0);
    expect(observedStates).toEqual(["active", "idle"]);
  });

  test("releases on document hidden visibility and re-acquires automatically on visibility restore", async () => {
    const env = createFakeEnvironment("visible");
    const controller = createScreenWakeLockController({
      navigatorLike: env.navigatorLike,
      documentLike: env.documentLike,
    });

    await controller.start();
    expect(controller.state).toBe("active");
    expect(env.requestCalls).toBe(1);

    // Switching tabs / hiding document releases the lock
    env.setVisibility("hidden");
    await Promise.resolve();
    await Promise.resolve();
    expect(env.sentinels[0]?.released).toBe(true);
    expect(controller.state).toBe("idle");

    // Returning to visible re-acquires a fresh sentinel automatically
    env.setVisibility("visible");
    await Promise.resolve();
    await Promise.resolve();
    expect(env.requestCalls).toBe(2);
    expect(controller.state).toBe("active");
    expect(env.sentinels[1]?.released).toBe(false);

    // Leaving study after restore releases the re-acquired sentinel
    await controller.stop();
    expect(env.sentinels[1]?.released).toBe(true);
    expect(controller.state).toBe("idle");

    // Subsequent visibility changes after stop do NOT re-acquire
    env.setVisibility("hidden");
    env.setVisibility("visible");
    await Promise.resolve();
    expect(env.requestCalls).toBe(2);
  });

  test("degrades silently on unsupported browsers or rejected requests", async () => {
    const unsupported = createScreenWakeLockController({
      navigatorLike: {},
      documentLike: null,
    });
    expect(unsupported.state).toBe("unsupported");
    expect(await unsupported.start()).toBe(false);
    await unsupported.stop();
    expect(unsupported.state).toBe("unsupported");

    const env = createFakeEnvironment("visible");
    env.setReject(true);
    const rejectedController = createScreenWakeLockController({
      navigatorLike: env.navigatorLike,
      documentLike: env.documentLike,
    });
    expect(await rejectedController.start()).toBe(false);
    expect(rejectedController.state).toBe("idle");
    await rejectedController.stop();
  });

  test("waits to acquire when started while hidden and acquires once visible", async () => {
    const env = createFakeEnvironment("hidden");
    const controller = createScreenWakeLockController({
      navigatorLike: env.navigatorLike,
      documentLike: env.documentLike,
    });

    expect(await controller.start()).toBe(false);
    expect(env.requestCalls).toBe(0);
    expect(controller.state).toBe("idle");

    env.setVisibility("visible");
    await Promise.resolve();
    await Promise.resolve();
    expect(env.requestCalls).toBe(1);
    expect(controller.state).toBe("active");

    await controller.stop();
  });
});
