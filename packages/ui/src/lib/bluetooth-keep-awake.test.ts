import { describe, expect, test } from "bun:test";
import {
  BLUETOOTH_KEEP_AWAKE_STORAGE_KEY,
  createBluetoothKeepAwakeController,
  type KeepAwakeAudioContextLike,
  readStoredBluetoothKeepAwake,
  writeStoredBluetoothKeepAwake,
} from "./bluetooth-keep-awake";

describe("bluetooth-keep-awake preference persistence", () => {
  test("defaults to false and persists boolean preference cleanly", () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, value);
      },
    };

    expect(readStoredBluetoothKeepAwake(storage)).toBe(false);

    writeStoredBluetoothKeepAwake(true, storage);
    expect(map.get(BLUETOOTH_KEEP_AWAKE_STORAGE_KEY)).toBe("true");
    expect(readStoredBluetoothKeepAwake(storage)).toBe(true);

    writeStoredBluetoothKeepAwake(false, storage);
    expect(map.get(BLUETOOTH_KEEP_AWAKE_STORAGE_KEY)).toBe("false");
    expect(readStoredBluetoothKeepAwake(storage)).toBe(false);
  });

  test("handles storage exceptions safely without throwing", () => {
    const brokenStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };

    expect(readStoredBluetoothKeepAwake(brokenStorage)).toBe(false);
    expect(() => writeStoredBluetoothKeepAwake(true, brokenStorage)).not.toThrow();
  });
});

describe("bluetooth-keep-awake Web Audio controller lifecycle", () => {
  test("initializes a single silent Web Audio graph, is idempotent on start, and closes cleanly on stop", async () => {
    const createdContexts: Array<{
      state: "suspended" | "running" | "closed";
      oscillatorStarted: boolean;
      oscillatorStopped: boolean;
      oscillatorDisconnected: boolean;
      gainValue: number;
      gainDisconnected: boolean;
      resumeCalls: number;
      closeCalls: number;
    }> = [];

    class FakeAudioContext implements KeepAwakeAudioContextLike {
      state: "suspended" | "running" | "closed" = "suspended";
      destination = {};
      private readonly record: (typeof createdContexts)[number];

      constructor() {
        this.record = {
          state: "suspended",
          oscillatorStarted: false,
          oscillatorStopped: false,
          oscillatorDisconnected: false,
          gainValue: 1,
          gainDisconnected: false,
          resumeCalls: 0,
          closeCalls: 0,
        };
        createdContexts.push(this.record);
      }

      createOscillator() {
        const rec = this.record;
        return {
          frequency: { value: 440 },
          connect: () => undefined,
          start: () => {
            rec.oscillatorStarted = true;
          },
          stop: () => {
            rec.oscillatorStopped = true;
          },
          disconnect: () => {
            rec.oscillatorDisconnected = true;
          },
        };
      }

      createGain() {
        const rec = this.record;
        return {
          gain: {
            get value() {
              return rec.gainValue;
            },
            set value(next: number) {
              rec.gainValue = next;
            },
          },
          connect: () => undefined,
          disconnect: () => {
            rec.gainDisconnected = true;
          },
        };
      }

      async resume() {
        this.record.resumeCalls += 1;
        this.state = "running";
        this.record.state = "running";
      }

      async close() {
        this.record.closeCalls += 1;
        this.state = "closed";
        this.record.state = "closed";
      }
    }

    const controller = createBluetoothKeepAwakeController({
      AudioContextCtor: FakeAudioContext,
      attachUnlockListeners: false,
    });

    expect(controller.isActive()).toBe(false);
    expect(controller.getState()).toBe("inactive");

    await controller.start();
    await controller.start(); // idempotent — must not leak a second AudioContext

    expect(createdContexts).toHaveLength(1);
    const first = createdContexts[0];
    expect(first?.oscillatorStarted).toBe(true);
    expect(first?.gainValue).toBeLessThan(0.001);
    expect(first?.resumeCalls).toBe(1);
    expect(controller.isActive()).toBe(true);
    expect(controller.getState()).toBe("running");

    await controller.stop();
    await controller.stop(); // idempotent

    expect(first?.oscillatorStopped).toBe(true);
    expect(first?.oscillatorDisconnected).toBe(true);
    expect(first?.gainDisconnected).toBe(true);
    expect(first?.closeCalls).toBe(1);
    expect(first?.state).toBe("closed");
    expect(controller.isActive()).toBe(false);
    expect(controller.getState()).toBe("inactive");
  });
});
