export const BLUETOOTH_KEEP_AWAKE_STORAGE_KEY = "openstudy-bluetooth-keep-awake";
export const BLUETOOTH_KEEP_AWAKE_EVENT = "openstudy:bluetooth-keep-awake-change";

export function parseBluetoothKeepAwakePreference(value: unknown): boolean {
  return value === "true" || value === true;
}

export function readStoredBluetoothKeepAwake(storage?: Pick<Storage, "getItem">): boolean {
  try {
    const store = storage ?? (typeof window !== "undefined" ? window.localStorage : undefined);
    return parseBluetoothKeepAwakePreference(store?.getItem(BLUETOOTH_KEEP_AWAKE_STORAGE_KEY));
  } catch {
    return false;
  }
}

export function writeStoredBluetoothKeepAwake(
  enabled: boolean,
  storage?: Pick<Storage, "setItem">,
): void {
  try {
    const store = storage ?? (typeof window !== "undefined" ? window.localStorage : undefined);
    store?.setItem(BLUETOOTH_KEEP_AWAKE_STORAGE_KEY, enabled ? "true" : "false");
    if (!storage && typeof window !== "undefined" && typeof CustomEvent === "function") {
      window.dispatchEvent(
        new CustomEvent<boolean>(BLUETOOTH_KEEP_AWAKE_EVENT, { detail: enabled }),
      );
    }
  } catch {
    // Ignore storage write errors (private browsing / quota exceeded)
  }
}

export interface KeepAwakeOscillatorLike {
  readonly frequency: { value: number };
  connect(destination: unknown): void;
  start(): void;
  stop(): void;
  disconnect(): void;
}

export interface KeepAwakeGainLike {
  readonly gain: { value: number };
  connect(destination: unknown): void;
  disconnect(): void;
}

export interface KeepAwakeAudioContextLike {
  readonly state: "suspended" | "running" | "closed" | string;
  readonly destination: unknown;
  createOscillator(): KeepAwakeOscillatorLike;
  createGain(): KeepAwakeGainLike;
  resume(): Promise<void>;
  close(): Promise<void>;
}

export type KeepAwakeAudioContextConstructor = new () => KeepAwakeAudioContextLike;

export type BluetoothKeepAwakeState = "inactive" | "running" | "suspended";

export interface BluetoothKeepAwakeController {
  start(): Promise<void>;
  stop(): Promise<void>;
  isActive(): boolean;
  getState(): BluetoothKeepAwakeState;
}

export interface BluetoothKeepAwakeControllerOptions {
  readonly AudioContextCtor?: KeepAwakeAudioContextConstructor;
  readonly attachUnlockListeners?: boolean;
}

function resolveDefaultAudioContextCtor(): KeepAwakeAudioContextConstructor | null {
  if (typeof window === "undefined") {
    return null;
  }
  const win = window as unknown as {
    AudioContext?: KeepAwakeAudioContextConstructor;
    webkitAudioContext?: KeepAwakeAudioContextConstructor;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

/**
 * Creates a Web Audio API keep-awake graph controller that keeps Bluetooth headphone
 * audio links active with an inaudible sub-threshold signal during Active Review, and
 * tears down and closes its `AudioContext` cleanly when leaving study.
 */
export function createBluetoothKeepAwakeController(
  options: BluetoothKeepAwakeControllerOptions = {},
): BluetoothKeepAwakeController {
  let audioContext: KeepAwakeAudioContextLike | null = null;
  let oscillator: KeepAwakeOscillatorLike | null = null;
  let gainNode: KeepAwakeGainLike | null = null;
  let unlockCleanup: (() => void) | null = null;

  const removeUnlockListeners = () => {
    if (unlockCleanup) {
      unlockCleanup();
      unlockCleanup = null;
    }
  };

  const attachGestureUnlock = (ctx: KeepAwakeAudioContextLike) => {
    if (options.attachUnlockListeners === false || typeof window === "undefined" || unlockCleanup) {
      return;
    }
    const handleUnlock = () => {
      if (audioContext !== ctx || ctx.state === "closed") {
        removeUnlockListeners();
        return;
      }
      void ctx
        .resume()
        .then(() => {
          if (ctx.state === "running") {
            removeUnlockListeners();
          }
        })
        .catch(() => {
          // Will retry on next user gesture
        });
    };
    window.addEventListener("pointerdown", handleUnlock, { passive: true });
    window.addEventListener("keydown", handleUnlock, { passive: true });
    unlockCleanup = () => {
      window.removeEventListener("pointerdown", handleUnlock);
      window.removeEventListener("keydown", handleUnlock);
    };
  };

  return {
    async start(): Promise<void> {
      if (audioContext && audioContext.state !== "closed") {
        if (audioContext.state === "suspended") {
          try {
            await audioContext.resume();
          } catch {
            attachGestureUnlock(audioContext);
          }
        }
        return;
      }

      const Ctor = options.AudioContextCtor ?? resolveDefaultAudioContextCtor();
      if (!Ctor) {
        return;
      }

      const ctx = new Ctor();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      // 20 Hz at ~-100 dBFS keeps OS/Bluetooth A2DP active while remaining completely inaudible.
      osc.frequency.value = 20;
      gain.gain.value = 0.00001;

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();

      audioContext = ctx;
      oscillator = osc;
      gainNode = gain;

      if (ctx.state === "suspended") {
        try {
          await ctx.resume();
        } catch {
          attachGestureUnlock(ctx);
        }
        if (ctx.state === "suspended") {
          attachGestureUnlock(ctx);
        }
      }
    },

    async stop(): Promise<void> {
      removeUnlockListeners();

      const osc = oscillator;
      const gain = gainNode;
      const ctx = audioContext;

      oscillator = null;
      gainNode = null;
      audioContext = null;

      if (osc) {
        try {
          osc.stop();
        } catch {
          // Already stopped
        }
        try {
          osc.disconnect();
        } catch {
          // Already disconnected
        }
      }

      if (gain) {
        try {
          gain.disconnect();
        } catch {
          // Already disconnected
        }
      }

      if (ctx && ctx.state !== "closed") {
        try {
          await ctx.close();
        } catch {
          // Ignore close errors if already closed
        }
      }
    },

    isActive(): boolean {
      return Boolean(audioContext && audioContext.state !== "closed");
    },

    getState(): BluetoothKeepAwakeState {
      if (!audioContext || audioContext.state === "closed") {
        return "inactive";
      }
      return audioContext.state === "running" ? "running" : "suspended";
    },
  };
}
