export interface WakeLockSentinelLike {
  readonly released?: boolean;
  release(): Promise<void>;
  addEventListener?(type: "release", listener: () => void): void;
  removeEventListener?(type: "release", listener: () => void): void;
}

export interface WakeLockApiLike {
  request(type: "screen"): Promise<WakeLockSentinelLike>;
}

export interface ScreenWakeLockNavigatorLike {
  readonly wakeLock?: WakeLockApiLike | null;
}

export interface ScreenWakeLockDocumentLike {
  readonly visibilityState: string;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}

export type ScreenWakeLockState = "unsupported" | "idle" | "active";

export interface CreateScreenWakeLockControllerOptions {
  readonly navigatorLike?: ScreenWakeLockNavigatorLike | null;
  readonly documentLike?: ScreenWakeLockDocumentLike | null;
  readonly onStateChange?: (state: ScreenWakeLockState) => void;
}

export interface ScreenWakeLockController {
  readonly state: ScreenWakeLockState;
  start(): Promise<boolean>;
  stop(): Promise<void>;
}

function getDefaultNavigator(): ScreenWakeLockNavigatorLike | null {
  if (typeof navigator === "undefined") {
    return null;
  }
  return navigator as unknown as ScreenWakeLockNavigatorLike;
}

function getDefaultDocument(): ScreenWakeLockDocumentLike | null {
  if (typeof document === "undefined") {
    return null;
  }
  return document as unknown as ScreenWakeLockDocumentLike;
}

/**
 * Manages the Screen Wake Lock API (`navigator.wakeLock`) during Active Review:
 * acquires on start when visible, releases on stop or `visibilityState === "hidden"`,
 * re-acquires automatically when visibility returns to `"visible"`, and degrades
 * silently on unsupported browsers or rejected requests.
 */
export function createScreenWakeLockController(
  options: CreateScreenWakeLockControllerOptions = {},
): ScreenWakeLockController {
  const nav = options.navigatorLike !== undefined ? options.navigatorLike : getDefaultNavigator();
  const doc = options.documentLike !== undefined ? options.documentLike : getDefaultDocument();
  const wakeLockApi =
    nav?.wakeLock && typeof nav.wakeLock.request === "function" ? nav.wakeLock : null;

  let currentState: ScreenWakeLockState = wakeLockApi ? "idle" : "unsupported";
  let desiredActive = false;
  let sentinel: WakeLockSentinelLike | null = null;
  let sentinelReleaseListener: (() => void) | null = null;
  let visibilityAttached = false;
  let generation = 0;

  function setState(next: ScreenWakeLockState): void {
    if (currentState !== next) {
      currentState = next;
      options.onStateChange?.(next);
    }
  }

  function clearSentinelReference(): void {
    if (sentinel && sentinelReleaseListener && typeof sentinel.removeEventListener === "function") {
      try {
        sentinel.removeEventListener("release", sentinelReleaseListener);
      } catch {
        // Ignore cleanup errors
      }
    }
    sentinel = null;
    sentinelReleaseListener = null;
  }

  async function releaseCurrentSentinel(): Promise<void> {
    const activeSentinel = sentinel;
    clearSentinelReference();
    if (activeSentinel && !activeSentinel.released) {
      try {
        await activeSentinel.release();
      } catch {
        // Ignore browser release rejections
      }
    }
    if (wakeLockApi) {
      setState("idle");
    }
  }

  async function acquireIfEligible(): Promise<boolean> {
    if (!wakeLockApi || !desiredActive) {
      return false;
    }
    if (doc && doc.visibilityState !== "visible") {
      setState("idle");
      return false;
    }
    if (sentinel && !sentinel.released) {
      setState("active");
      return true;
    }

    const requestGen = ++generation;
    try {
      const acquired = await wakeLockApi.request("screen");
      // If stop() or hidden visibility happened while request() was pending, release immediately.
      if (
        requestGen !== generation ||
        !desiredActive ||
        (doc && doc.visibilityState !== "visible")
      ) {
        try {
          if (!acquired.released) {
            await acquired.release();
          }
        } catch {
          // Ignore
        }
        return false;
      }

      clearSentinelReference();
      sentinel = acquired;
      const onReleased = () => {
        if (sentinel === acquired) {
          clearSentinelReference();
          if (wakeLockApi) {
            setState("idle");
          }
        }
      };
      sentinelReleaseListener = onReleased;
      if (typeof acquired.addEventListener === "function") {
        acquired.addEventListener("release", onReleased);
      }
      setState("active");
      return true;
    } catch {
      if (wakeLockApi) {
        setState("idle");
      }
      return false;
    }
  }

  const handleVisibilityChange = () => {
    if (!desiredActive) {
      return;
    }
    if (doc && doc.visibilityState === "visible") {
      void acquireIfEligible();
    } else {
      generation += 1;
      void releaseCurrentSentinel();
    }
  };

  function attachVisibilityListener(): void {
    if (doc && !visibilityAttached) {
      doc.addEventListener("visibilitychange", handleVisibilityChange);
      visibilityAttached = true;
    }
  }

  function detachVisibilityListener(): void {
    if (doc && visibilityAttached) {
      doc.removeEventListener("visibilitychange", handleVisibilityChange);
      visibilityAttached = false;
    }
  }

  return {
    get state(): ScreenWakeLockState {
      return currentState;
    },

    async start(): Promise<boolean> {
      if (!wakeLockApi) {
        return false;
      }
      desiredActive = true;
      attachVisibilityListener();
      return acquireIfEligible();
    },

    async stop(): Promise<void> {
      desiredActive = false;
      generation += 1;
      detachVisibilityListener();
      await releaseCurrentSentinel();
    },
  };
}
