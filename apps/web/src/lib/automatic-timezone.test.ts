import { describe, expect, test } from "bun:test";
import {
  type AutomaticTimezoneCheckContext,
  createAutomaticTimezoneRunner,
  resolveAutomaticTimezonePreview,
} from "./automatic-timezone";

describe("resolveAutomaticTimezonePreview", () => {
  test("previews the detected zone when moving forward or keeping the same Study Day", () => {
    // 2026-06-15 08:00 UTC -> LA is 01:00 (2026-06-14 Study Day), Tokyo is 17:00 (2026-06-15 Study Day)
    const now = Date.parse("2026-06-15T08:00:00Z");
    expect(
      resolveAutomaticTimezonePreview({
        currentTimezone: "America/Los_Angeles",
        detectedTimezone: "Asia/Tokyo",
        dayRolloverHour: 4,
        now,
      }),
    ).toEqual({ timezone: "Asia/Tokyo" });
  });

  test("keeps the current zone and reports waitingFor when moving backwards", () => {
    // 2026-06-15 08:00 UTC -> Tokyo is on 2026-06-15, LA is still on 2026-06-14
    const now = Date.parse("2026-06-15T08:00:00Z");
    expect(
      resolveAutomaticTimezonePreview({
        currentTimezone: "Asia/Tokyo",
        detectedTimezone: "America/Los_Angeles",
        dayRolloverHour: 4,
        now,
      }),
    ).toEqual({
      timezone: "Asia/Tokyo",
      waitingFor: "America/Los_Angeles",
    });
  });

  test("keeps the current zone when the detected timezone is missing or invalid", () => {
    const now = Date.parse("2026-06-15T08:00:00Z");
    expect(
      resolveAutomaticTimezonePreview({
        currentTimezone: "America/New_York",
        detectedTimezone: null,
        dayRolloverHour: 4,
        now,
      }),
    ).toEqual({ timezone: "America/New_York" });
    expect(
      resolveAutomaticTimezonePreview({
        currentTimezone: "America/New_York",
        detectedTimezone: "Not/A_Zone",
        dayRolloverHour: 4,
        now,
      }),
    ).toEqual({ timezone: "America/New_York" });
  });
});

describe("createAutomaticTimezoneRunner", () => {
  test("aborts an in-flight check before PATCH if study begins mid-flight, then flushes on session end", async () => {
    const gate = Promise.withResolvers<void>();
    const triggers: string[] = [];
    const notices: string[] = [];
    let patches = 0;

    const runner = createAutomaticTimezoneRunner({
      isVisible: () => true,
      onNotice: (tz) => notices.push(tz),
      onCheck: async ({ trigger, shouldDefer }: AutomaticTimezoneCheckContext) => {
        triggers.push(trigger);
        if (triggers.length === 1) {
          await gate.promise;
          if (shouldDefer()) return null;
        }
        patches += 1;
        return "Asia/Tokyo";
      },
    });

    // Open starts check #1, which pauses on async overview refresh.
    runner.syncState({ enabled: true, inStudySession: false });
    await Promise.resolve();
    expect(triggers).toEqual(["open"]);

    // User clicks into a study session before overview refresh resolves.
    runner.syncState({ enabled: true, inStudySession: true });
    gate.resolve();
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Must NOT patch or show notice while studying.
    expect(patches).toBe(0);
    expect(notices).toEqual([]);

    // Once the study session ends, the deferred check runs and notifies.
    runner.syncState({ enabled: true, inStudySession: false });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(triggers).toEqual(["open", "session-end"]);
    expect(patches).toBe(1);
    expect(notices).toEqual(["Asia/Tokyo"]);
  });

  test("queues a follow-up check instead of dropping triggers arriving while in flight", async () => {
    const gate = Promise.withResolvers<void>();
    const triggers: string[] = [];
    const notices: string[] = [];

    const runner = createAutomaticTimezoneRunner({
      isVisible: () => true,
      onNotice: (tz) => notices.push(tz),
      onCheck: async ({ trigger }) => {
        triggers.push(trigger);
        if (triggers.length === 1) {
          await gate.promise;
          return null;
        }
        return "Asia/Tokyo";
      },
    });

    runner.syncState({ enabled: true, inStudySession: false });
    await Promise.resolve();
    // A return trigger arrives while the initial check is still in flight.
    runner.trigger("return");
    gate.resolve();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(triggers).toEqual(["open", "return"]);
    expect(notices).toEqual(["Asia/Tokyo"]);
  });

  test("flushes a post-session check when enabled was false at session end and later becomes true", async () => {
    const triggers: string[] = [];
    const notices: string[] = [];

    const runner = createAutomaticTimezoneRunner({
      isVisible: () => true,
      onNotice: (tz) => notices.push(tz),
      onCheck: async ({ trigger }) => {
        triggers.push(trigger);
        return trigger === "session-end" ? "Asia/Tokyo" : null;
      },
    });

    runner.syncState({ enabled: true, inStudySession: false });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(triggers).toEqual(["open"]);

    // Enter study, temporarily disable (e.g. pending offline preferences), end study while disabled.
    runner.syncState({ enabled: true, inStudySession: true });
    runner.syncState({ enabled: false, inStudySession: true });
    runner.syncState({ enabled: false, inStudySession: false });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(triggers).toEqual(["open"]);

    // Re-enable once pending preferences sync -> flushes deferred session-end check.
    runner.syncState({ enabled: true, inStudySession: false });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(triggers).toEqual(["open", "session-end"]);
    expect(notices).toEqual(["Asia/Tokyo"]);
  });

  test("isEligible reflects study entry mid-PATCH without queueing a duplicate check, and suppresses post-commit invalidation and notices", async () => {
    const patchGate = Promise.withResolvers<void>();
    const notices: string[] = [];
    let invalidations = 0;
    let checkCalls = 0;

    const runner = createAutomaticTimezoneRunner({
      isVisible: () => true,
      onNotice: (tz) => notices.push(tz),
      onCheck: async ({ shouldDefer, isEligible }) => {
        checkCalls += 1;
        if (shouldDefer()) return null;
        await patchGate.promise;
        if (isEligible()) {
          invalidations += 1;
        }
        return "Asia/Tokyo";
      },
    });

    runner.syncState({ enabled: true, inStudySession: false });
    await Promise.resolve();
    expect(checkCalls).toBe(1);

    // User enters a study session while PATCH is already in flight.
    runner.syncState({ enabled: true, inStudySession: true });
    patchGate.resolve();
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Neither invalidation nor notice runs during the active study session.
    expect(invalidations).toBe(0);
    expect(notices).toEqual([]);
    expect(checkCalls).toBe(1);
  });

  test("dispose suppresses post-unmount notices, eligibility, and deferred follow-up checks", async () => {
    const gate = Promise.withResolvers<void>();
    const notices: string[] = [];
    const eligibleAfterResolve: boolean[] = [];
    let checkCalls = 0;

    const runner = createAutomaticTimezoneRunner({
      isVisible: () => true,
      onNotice: (tz) => notices.push(tz),
      onCheck: async ({ isEligible }) => {
        checkCalls += 1;
        await gate.promise;
        eligibleAfterResolve.push(isEligible());
        return "Asia/Tokyo";
      },
    });

    runner.syncState({ enabled: true, inStudySession: false });
    await Promise.resolve();
    // Queue a deferred return trigger while in flight, then dispose (unmount).
    runner.trigger("return");
    runner.dispose();
    gate.resolve();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(eligibleAfterResolve).toEqual([false]);
    expect(notices).toEqual([]);
    expect(checkCalls).toBe(1);

    // Later state updates or triggers after dispose are ignored.
    runner.syncState({ enabled: true, inStudySession: false });
    runner.trigger("return");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(checkCalls).toBe(1);
  });
});
