import { describe, expect, test } from "bun:test";
import type { CollectionOverviewData } from "../server/runtime-registry";
import {
  type AutomaticTimezoneFetch,
  createAutomaticTimezoneRunner,
  createOnlineAutomaticTimezoneRunner,
} from "./automatic-timezone";

// 2026-06-15 08:00 UTC -> LA is 01:00 (2026-06-14 Study Day at rollover 4), Tokyo is 17:00 (2026-06-15 Study Day)
const PINNED_NOW = Date.parse("2026-06-15T08:00:00Z");

function makeOverview(
  overrides: {
    readonly userId?: string;
    readonly revision?: number;
    readonly timezone?: string;
    readonly timezoneAutomatic?: boolean;
    readonly dayRolloverHour?: number;
    readonly timezoneAwaitingChoice?: boolean;
  } = {},
): CollectionOverviewData {
  return {
    collection: {
      id: "col-1",
      userId: overrides.userId ?? "user-1",
      revision: overrides.revision ?? 1,
      timezone: overrides.timezone ?? "America/Los_Angeles",
      timezoneAutomatic: overrides.timezoneAutomatic ?? true,
      dayRolloverHour: overrides.dayRolloverHour ?? 4,
    },
    timezoneAwaitingChoice: overrides.timezoneAwaitingChoice ?? false,
  } as unknown as CollectionOverviewData;
}

function jsonPreferencesResponse(
  overview: CollectionOverviewData,
  options: {
    readonly status?: number;
    readonly collectionTimezone?: string;
    readonly collectionUserId?: string;
    readonly includeOverview?: boolean;
  } = {},
): Response {
  const timezone = options.collectionTimezone ?? overview.collection.timezone;
  const userId = options.collectionUserId ?? overview.collection.userId;
  return new Response(
    JSON.stringify({
      collection: { userId, timezone },
      ...(options.includeOverview === false ? {} : { overview }),
    }),
    {
      status: options.status ?? 200,
      headers: { "content-type": "application/json" },
    },
  );
}

async function flushAsync(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 10));
}

describe("createOnlineAutomaticTimezoneRunner", () => {
  test("skips refreshOverview on open when replica is not ahead, PATCHes preferences, commits overview, invalidates routes, and notifies", async () => {
    const initial = makeOverview({ timezone: "America/Los_Angeles", revision: 5 });
    const updated = makeOverview({ timezone: "Asia/Tokyo", revision: 6 });
    let refreshCalls = 0;
    const commits: CollectionOverviewData[] = [];
    let invalidations = 0;
    const notices: string[] = [];
    const requests: Array<{ readonly input: string | URL | Request; readonly init?: RequestInit }> =
      [];

    const fakeFetch: AutomaticTimezoneFetch = async (input, init) => {
      requests.push({ input, init });
      return jsonPreferencesResponse(updated);
    };

    const runner = createOnlineAutomaticTimezoneRunner({
      userId: "user-1",
      getOverview: () => initial,
      getReplicaRevision: () => 5,
      ownsLiveSession: () => true,
      refreshOverview: async () => {
        refreshCalls += 1;
        return initial;
      },
      commitOverview: (overview) => commits.push(overview),
      invalidateRoutes: () => {
        invalidations += 1;
        return Promise.reject(new Error("router busy"));
      },
      onNotice: (tz) => notices.push(tz),
      detectTimezone: () => "Asia/Tokyo",
      fetch: fakeFetch,
      now: () => PINNED_NOW,
      createOperationId: () => "op-123",
      isVisible: () => true,
    });

    runner.syncState({ enabled: true, inStudySession: false });
    await flushAsync();

    expect(refreshCalls).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.input).toBe("/api/collection/preferences");
    expect(requests[0]?.init?.method).toBe("PATCH");
    expect(requests[0]?.init?.credentials).toBe("same-origin");
    expect(JSON.parse(String(requests[0]?.init?.body))).toEqual({
      timezone: "Asia/Tokyo",
      automaticUpdate: true,
      operationId: "op-123",
    });
    expect(commits).toEqual([updated]);
    expect(invalidations).toBe(1);
    expect(notices).toEqual(["Asia/Tokyo"]);
  });

  test("refreshes overview on replicaAhead open, return, and session-end, falling back to latest getOverview on rejected or null refresh", async () => {
    let current = makeOverview({ timezone: "America/Los_Angeles", revision: 5 });
    const updated = makeOverview({ timezone: "Asia/Tokyo", revision: 8 });
    let replicaRevision = 6;
    let refreshMode: "ok" | "reject" | "null" = "ok";
    const refreshLog: string[] = [];
    const commits: CollectionOverviewData[] = [];
    const notices: string[] = [];

    const runner = createOnlineAutomaticTimezoneRunner({
      userId: "user-1",
      getOverview: () => current,
      getReplicaRevision: () => replicaRevision,
      ownsLiveSession: () => true,
      refreshOverview: async () => {
        refreshLog.push(refreshMode);
        if (refreshMode === "ok") {
          current = makeOverview({ timezone: "America/Los_Angeles", revision: 6 });
          return current;
        }
        if (refreshMode === "reject") {
          // Overview updates while refresh fails; fallback must read fresh getOverview().
          current = makeOverview({ timezone: "America/Los_Angeles", revision: 7 });
          throw new Error("network down");
        }
        current = makeOverview({ timezone: "America/Los_Angeles", revision: 7 });
        return null;
      },
      commitOverview: (overview) => {
        commits.push(overview);
        current = overview;
      },
      invalidateRoutes: () => undefined,
      onNotice: (tz) => notices.push(tz),
      detectTimezone: () => "Asia/Tokyo",
      fetch: async () => jsonPreferencesResponse(updated),
      now: () => PINNED_NOW,
      createOperationId: () => "op-refresh",
      isVisible: () => true,
    });

    // 1. replicaAhead on "open" triggers refreshOverview().
    runner.syncState({ enabled: true, inStudySession: false });
    await flushAsync();
    expect(refreshLog).toEqual(["ok"]);
    expect(notices).toEqual(["Asia/Tokyo"]);

    // 2. "return" always refreshes even when replica is not ahead; rejected refresh falls back to latest getOverview().
    replicaRevision = 1;
    current = makeOverview({ timezone: "Asia/Tokyo", revision: 7 });
    refreshMode = "reject";
    runner.trigger("return");
    await flushAsync();
    expect(refreshLog).toEqual(["ok", "reject"]);
    expect(notices).toEqual(["Asia/Tokyo", "Asia/Tokyo"]);

    // 3. "session-end" refreshes; null refresh falls back to latest getOverview().
    current = makeOverview({ timezone: "Asia/Tokyo", revision: 7 });
    refreshMode = "null";
    runner.syncState({ enabled: true, inStudySession: true });
    runner.syncState({ enabled: true, inStudySession: false });
    await flushAsync();
    expect(refreshLog).toEqual(["ok", "reject", "null"]);
    expect(notices).toEqual(["Asia/Tokyo", "Asia/Tokyo", "Asia/Tokyo"]);
    expect(commits).toEqual([updated, updated, updated]);
  });

  test("aborts before PATCH if study starts while refreshOverview is in flight, then flushes on session-end", async () => {
    const refreshGate = Promise.withResolvers<CollectionOverviewData | null>();
    const initial = makeOverview({ timezone: "America/Los_Angeles", revision: 1 });
    const updated = makeOverview({ timezone: "Asia/Tokyo", revision: 2 });
    let refreshCalls = 0;
    let patchCalls = 0;
    const commits: CollectionOverviewData[] = [];
    let invalidations = 0;
    const notices: string[] = [];

    const runner = createOnlineAutomaticTimezoneRunner({
      userId: "user-1",
      getOverview: () => initial,
      getReplicaRevision: () => 2,
      ownsLiveSession: () => true,
      refreshOverview: async () => {
        refreshCalls += 1;
        if (refreshCalls === 1) return refreshGate.promise;
        return initial;
      },
      commitOverview: (overview) => commits.push(overview),
      invalidateRoutes: () => {
        invalidations += 1;
      },
      onNotice: (tz) => notices.push(tz),
      detectTimezone: () => "Asia/Tokyo",
      fetch: async () => {
        patchCalls += 1;
        return jsonPreferencesResponse(updated);
      },
      now: () => PINNED_NOW,
      isVisible: () => true,
    });

    runner.syncState({ enabled: true, inStudySession: false });
    await Promise.resolve();
    expect(refreshCalls).toBe(1);

    // Study session starts while refresh is still in flight.
    runner.syncState({ enabled: true, inStudySession: true });
    refreshGate.resolve(initial);
    await flushAsync();

    expect(patchCalls).toBe(0);
    expect(commits).toEqual([]);
    expect(invalidations).toBe(0);
    expect(notices).toEqual([]);

    // Ending the study session flushes the deferred check.
    runner.syncState({ enabled: true, inStudySession: false });
    await flushAsync();

    expect(refreshCalls).toBe(2);
    expect(patchCalls).toBe(1);
    expect(commits).toEqual([updated]);
    expect(invalidations).toBe(1);
    expect(notices).toEqual(["Asia/Tokyo"]);
  });

  test("commits overview when study starts or syncing disables mid-PATCH, suppresses invalidation and notice, and does not queue a duplicate retry", async () => {
    // 1. Study starts mid-PATCH.
    const patchGate = Promise.withResolvers<Response>();
    const initial = makeOverview({ timezone: "America/Los_Angeles", revision: 1 });
    const updated = makeOverview({ timezone: "Asia/Tokyo", revision: 2 });
    let patchCalls = 0;
    const commits: CollectionOverviewData[] = [];
    let invalidations = 0;
    const notices: string[] = [];

    const runner = createOnlineAutomaticTimezoneRunner({
      userId: "user-1",
      getOverview: () => initial,
      ownsLiveSession: () => true,
      refreshOverview: async () => initial,
      commitOverview: (overview) => commits.push(overview),
      invalidateRoutes: () => {
        invalidations += 1;
      },
      onNotice: (tz) => notices.push(tz),
      detectTimezone: () => "Asia/Tokyo",
      fetch: async () => {
        patchCalls += 1;
        return patchGate.promise;
      },
      now: () => PINNED_NOW,
      isVisible: () => true,
    });

    runner.syncState({ enabled: true, inStudySession: false });
    await Promise.resolve();
    expect(patchCalls).toBe(1);

    runner.syncState({ enabled: true, inStudySession: true });
    patchGate.resolve(jsonPreferencesResponse(updated));
    await flushAsync();

    expect(commits).toEqual([updated]);
    expect(invalidations).toBe(0);
    expect(notices).toEqual([]);
    expect(patchCalls).toBe(1);

    // 2. Disabling mid-PATCH and re-enabling must not trigger a duplicate retry either.
    const secondGate = Promise.withResolvers<Response>();
    let secondPatches = 0;
    const secondCommits: CollectionOverviewData[] = [];
    let secondInvalidations = 0;
    const secondNotices: string[] = [];

    const secondRunner = createOnlineAutomaticTimezoneRunner({
      userId: "user-1",
      getOverview: () => initial,
      ownsLiveSession: () => true,
      refreshOverview: async () => initial,
      commitOverview: (overview) => secondCommits.push(overview),
      invalidateRoutes: () => {
        secondInvalidations += 1;
      },
      onNotice: (tz) => secondNotices.push(tz),
      detectTimezone: () => "Asia/Tokyo",
      fetch: async () => {
        secondPatches += 1;
        return secondGate.promise;
      },
      now: () => PINNED_NOW,
      isVisible: () => true,
    });

    secondRunner.syncState({ enabled: true, inStudySession: false });
    await Promise.resolve();
    expect(secondPatches).toBe(1);

    secondRunner.syncState({ enabled: false, inStudySession: false });
    secondGate.resolve(jsonPreferencesResponse(updated));
    await flushAsync();

    expect(secondCommits).toEqual([updated]);
    expect(secondInvalidations).toBe(0);
    expect(secondNotices).toEqual([]);

    secondRunner.syncState({ enabled: true, inStudySession: false });
    await flushAsync();
    expect(secondPatches).toBe(1);
  });

  test("never commits, invalidates, notifies, or defers on session ownership loss or userId mismatch", async () => {
    // 1. Ownership lost before start -> skips refresh/PATCH and does not defer a retry.
    {
      let owns = false;
      let refreshes = 0;
      let patches = 0;
      const runner = createOnlineAutomaticTimezoneRunner({
        userId: "user-1",
        getOverview: () => makeOverview({ timezone: "America/Los_Angeles", revision: 1 }),
        getReplicaRevision: () => 5,
        ownsLiveSession: () => owns,
        refreshOverview: async () => {
          refreshes += 1;
          return makeOverview();
        },
        commitOverview: () => {
          throw new Error("should not commit");
        },
        invalidateRoutes: () => {
          throw new Error("should not invalidate");
        },
        onNotice: () => {
          throw new Error("should not notify");
        },
        detectTimezone: () => "Asia/Tokyo",
        fetch: async () => {
          patches += 1;
          return jsonPreferencesResponse(makeOverview({ timezone: "Asia/Tokyo" }));
        },
        now: () => PINNED_NOW,
        isVisible: () => true,
      });

      runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();
      expect(refreshes).toBe(0);
      expect(patches).toBe(0);

      owns = true;
      runner.syncState({ enabled: false, inStudySession: false });
      runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();
      expect(refreshes).toBe(0);
      expect(patches).toBe(0);
    }

    // 2. Ownership lost mid-refresh (even when enabled also flips false) -> aborts without queueing a deferred retry.
    {
      let owns = true;
      const refreshGate = Promise.withResolvers<CollectionOverviewData | null>();
      const initial = makeOverview({ timezone: "America/Los_Angeles", revision: 1 });
      let refreshes = 0;
      let patches = 0;
      const runner = createOnlineAutomaticTimezoneRunner({
        userId: "user-1",
        getOverview: () => initial,
        getReplicaRevision: () => 2,
        ownsLiveSession: () => owns,
        refreshOverview: async () => {
          refreshes += 1;
          return refreshes === 1 ? refreshGate.promise : initial;
        },
        commitOverview: () => {
          throw new Error("should not commit");
        },
        invalidateRoutes: () => {
          throw new Error("should not invalidate");
        },
        onNotice: () => {
          throw new Error("should not notify");
        },
        detectTimezone: () => "Asia/Tokyo",
        fetch: async () => {
          patches += 1;
          return jsonPreferencesResponse(makeOverview({ timezone: "Asia/Tokyo" }));
        },
        now: () => PINNED_NOW,
        isVisible: () => true,
      });

      runner.syncState({ enabled: true, inStudySession: false });
      await Promise.resolve();
      expect(refreshes).toBe(1);

      owns = false;
      runner.syncState({ enabled: false, inStudySession: false });
      refreshGate.resolve(initial);
      await flushAsync();
      expect(patches).toBe(0);

      // Re-acquiring session and re-enabling must NOT fire a deferred retry from the lost session.
      owns = true;
      runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();
      expect(refreshes).toBe(1);
      expect(patches).toBe(0);
    }

    // 3. Ownership lost mid-PATCH before response.json() -> skips JSON parse, commit, invalidation, and notice.
    {
      let owns = true;
      const patchGate = Promise.withResolvers<Response>();
      let jsonCalls = 0;
      const runner = createOnlineAutomaticTimezoneRunner({
        userId: "user-1",
        getOverview: () => makeOverview({ timezone: "America/Los_Angeles" }),
        ownsLiveSession: () => owns,
        refreshOverview: async () => makeOverview(),
        commitOverview: () => {
          throw new Error("should not commit");
        },
        invalidateRoutes: () => {
          throw new Error("should not invalidate");
        },
        onNotice: () => {
          throw new Error("should not notify");
        },
        detectTimezone: () => "Asia/Tokyo",
        fetch: () => patchGate.promise,
        now: () => PINNED_NOW,
        isVisible: () => true,
      });

      runner.syncState({ enabled: true, inStudySession: false });
      await Promise.resolve();
      owns = false;
      patchGate.resolve({
        ok: true,
        json: async () => {
          jsonCalls += 1;
          return {
            collection: { userId: "user-1", timezone: "Asia/Tokyo" },
            overview: makeOverview({ timezone: "Asia/Tokyo" }),
          };
        },
      } as unknown as Response);
      await flushAsync();
      expect(jsonCalls).toBe(0);
    }

    // 4. Ownership lost while response.json() is resolving -> never commits, invalidates, or notifies.
    {
      let owns = true;
      let jsonStarted = false;
      const jsonGate = Promise.withResolvers<unknown>();
      const commits: CollectionOverviewData[] = [];
      let invalidations = 0;
      const notices: string[] = [];
      const runner = createOnlineAutomaticTimezoneRunner({
        userId: "user-1",
        getOverview: () => makeOverview({ timezone: "America/Los_Angeles" }),
        ownsLiveSession: () => owns,
        refreshOverview: async () => makeOverview(),
        commitOverview: (overview) => commits.push(overview),
        invalidateRoutes: () => {
          invalidations += 1;
        },
        onNotice: (tz) => notices.push(tz),
        detectTimezone: () => "Asia/Tokyo",
        fetch: async () =>
          ({
            ok: true,
            json: () => {
              jsonStarted = true;
              return jsonGate.promise;
            },
          }) as unknown as Response,
        now: () => PINNED_NOW,
        isVisible: () => true,
      });

      runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();
      expect(jsonStarted).toBe(true);
      owns = false;
      jsonGate.resolve({
        collection: { userId: "user-1", timezone: "Asia/Tokyo" },
        overview: makeOverview({ timezone: "Asia/Tokyo" }),
      });
      await flushAsync();
      expect(commits).toEqual([]);
      expect(invalidations).toBe(0);
      expect(notices).toEqual([]);
    }

    // 5. userId mismatch on overview -> sends no PATCH.
    {
      let patches = 0;
      const runner = createOnlineAutomaticTimezoneRunner({
        userId: "user-1",
        getOverview: () => makeOverview({ userId: "user-2", timezone: "America/Los_Angeles" }),
        ownsLiveSession: () => true,
        refreshOverview: async () =>
          makeOverview({ userId: "user-2", timezone: "America/Los_Angeles" }),
        commitOverview: () => {
          throw new Error("should not commit");
        },
        invalidateRoutes: () => {
          throw new Error("should not invalidate");
        },
        onNotice: () => {
          throw new Error("should not notify");
        },
        detectTimezone: () => "Asia/Tokyo",
        fetch: async () => {
          patches += 1;
          return jsonPreferencesResponse(makeOverview({ timezone: "Asia/Tokyo" }));
        },
        now: () => PINNED_NOW,
        isVisible: () => true,
      });

      runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();
      expect(patches).toBe(0);
    }

    // 6. userId mismatch on PATCH response body -> never commits, invalidates, or notifies.
    for (const responseBody of [
      {
        collection: { timezone: "Asia/Tokyo" },
        overview: makeOverview({ userId: "user-2", timezone: "Asia/Tokyo" }),
      },
      {
        collection: { userId: "user-2", timezone: "Asia/Tokyo" },
      },
    ]) {
      let patches = 0;
      const commits: CollectionOverviewData[] = [];
      let invalidations = 0;
      const notices: string[] = [];

      const runner = createOnlineAutomaticTimezoneRunner({
        userId: "user-1",
        getOverview: () => makeOverview({ userId: "user-1", timezone: "America/Los_Angeles" }),
        ownsLiveSession: () => true,
        refreshOverview: async () =>
          makeOverview({ userId: "user-1", timezone: "America/Los_Angeles" }),
        commitOverview: (overview) => commits.push(overview),
        invalidateRoutes: () => {
          invalidations += 1;
        },
        onNotice: (tz) => notices.push(tz),
        detectTimezone: () => "Asia/Tokyo",
        fetch: async () => {
          patches += 1;
          return new Response(JSON.stringify(responseBody), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
        now: () => PINNED_NOW,
        isVisible: () => true,
      });

      runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();
      expect(patches).toBe(1);
      expect(commits).toEqual([]);
      expect(invalidations).toBe(0);
      expect(notices).toEqual([]);
    }
  });

  test("enforces eligibility and monotonic gates, and commits server no-op overview without invalidating or notifying", async () => {
    const noPatchCases: ReadonlyArray<{
      readonly label: string;
      readonly overview: CollectionOverviewData | null;
      readonly detected: string | null;
      readonly expectRefreshOnReturn?: boolean;
    }> = [
      {
        label: "timezoneAwaitingChoice",
        overview: makeOverview({
          timezone: "America/Los_Angeles",
          timezoneAwaitingChoice: true,
        }),
        detected: "Asia/Tokyo",
      },
      {
        label: "timezoneAutomatic disabled",
        overview: makeOverview({
          timezone: "America/Los_Angeles",
          timezoneAutomatic: false,
        }),
        detected: "Asia/Tokyo",
      },
      {
        label: "missing detected timezone skips refresh",
        overview: makeOverview({ timezone: "America/Los_Angeles" }),
        detected: null,
        expectRefreshOnReturn: false,
      },
      {
        label: "invalid detected timezone",
        overview: makeOverview({ timezone: "America/Los_Angeles" }),
        detected: "Not/A_Zone",
      },
      {
        label: "monotonic wait (Tokyo -> LA on earlier Study Day)",
        overview: makeOverview({ timezone: "Asia/Tokyo", dayRolloverHour: 4 }),
        detected: "America/Los_Angeles",
      },
      {
        label: "unchanged timezone",
        overview: makeOverview({ timezone: "Asia/Tokyo" }),
        detected: "Asia/Tokyo",
      },
    ];

    for (const scenario of noPatchCases) {
      let refreshes = 0;
      let patches = 0;
      const runner = createOnlineAutomaticTimezoneRunner({
        userId: "user-1",
        getOverview: () => scenario.overview,
        ownsLiveSession: () => true,
        refreshOverview: async () => {
          refreshes += 1;
          return scenario.overview;
        },
        commitOverview: () => {
          throw new Error(`should not commit (${scenario.label})`);
        },
        invalidateRoutes: () => {
          throw new Error(`should not invalidate (${scenario.label})`);
        },
        onNotice: () => {
          throw new Error(`should not notify (${scenario.label})`);
        },
        detectTimezone: () => scenario.detected,
        fetch: async () => {
          patches += 1;
          return jsonPreferencesResponse(makeOverview({ timezone: "Asia/Tokyo" }));
        },
        now: () => PINNED_NOW,
        isVisible: () => true,
      });

      runner.syncState({ enabled: true, inStudySession: false });
      runner.trigger("return");
      await flushAsync();
      expect(patches, scenario.label).toBe(0);
      if (scenario.expectRefreshOnReturn === false) {
        expect(refreshes, scenario.label).toBe(0);
      }
    }

    // Non-OK response skips commit, invalidation, and notice.
    {
      const commits: CollectionOverviewData[] = [];
      let invalidations = 0;
      const notices: string[] = [];
      const runner = createOnlineAutomaticTimezoneRunner({
        userId: "user-1",
        getOverview: () => makeOverview({ timezone: "America/Los_Angeles" }),
        ownsLiveSession: () => true,
        refreshOverview: async () => makeOverview({ timezone: "America/Los_Angeles" }),
        commitOverview: (overview) => commits.push(overview),
        invalidateRoutes: () => {
          invalidations += 1;
        },
        onNotice: (tz) => notices.push(tz),
        detectTimezone: () => "Asia/Tokyo",
        fetch: async () =>
          jsonPreferencesResponse(makeOverview({ timezone: "Asia/Tokyo" }), { status: 500 }),
        now: () => PINNED_NOW,
        isVisible: () => true,
      });

      runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();
      expect(commits).toEqual([]);
      expect(invalidations).toBe(0);
      expect(notices).toEqual([]);
    }

    // 200 response where server kept original timezone (e.g. Automatic turned off on server) commits overview without invalidating or notifying.
    {
      const serverFixedOverview = makeOverview({
        timezone: "America/Los_Angeles",
        timezoneAutomatic: false,
        revision: 9,
      });
      const commits: CollectionOverviewData[] = [];
      let invalidations = 0;
      const notices: string[] = [];

      const runner = createOnlineAutomaticTimezoneRunner({
        userId: "user-1",
        getOverview: () => makeOverview({ timezone: "America/Los_Angeles", revision: 8 }),
        ownsLiveSession: () => true,
        refreshOverview: async () => makeOverview({ timezone: "America/Los_Angeles", revision: 8 }),
        commitOverview: (overview) => commits.push(overview),
        invalidateRoutes: () => {
          invalidations += 1;
        },
        onNotice: (tz) => notices.push(tz),
        detectTimezone: () => "Asia/Tokyo",
        fetch: async () =>
          jsonPreferencesResponse(serverFixedOverview, {
            status: 200,
            collectionTimezone: "America/Los_Angeles",
          }),
        now: () => PINNED_NOW,
        isVisible: () => true,
      });

      runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();
      expect(commits).toEqual([serverFixedOverview]);
      expect(invalidations).toBe(0);
      expect(notices).toEqual([]);
    }
  });

  test("queues triggers arriving in flight, flushes session-end once re-enabled, and defers while tab is hidden", async () => {
    // 1. Trigger arriving while in flight queues one follow-up instead of dropping.
    {
      const gate = Promise.withResolvers<CollectionOverviewData | null>();
      let detected = "America/Los_Angeles";
      let current = makeOverview({ timezone: "America/Los_Angeles", revision: 1 });
      const updated = makeOverview({ timezone: "Asia/Tokyo", revision: 2 });
      let refreshes = 0;
      const notices: string[] = [];

      const runner = createOnlineAutomaticTimezoneRunner({
        userId: "user-1",
        getOverview: () => current,
        getReplicaRevision: () => 2,
        ownsLiveSession: () => true,
        refreshOverview: async () => {
          refreshes += 1;
          if (refreshes === 1) return gate.promise;
          return current;
        },
        commitOverview: (overview) => {
          current = overview;
        },
        invalidateRoutes: () => undefined,
        onNotice: (tz) => notices.push(tz),
        detectTimezone: () => detected,
        fetch: async () => jsonPreferencesResponse(updated),
        now: () => PINNED_NOW,
        isVisible: () => true,
      });

      runner.syncState({ enabled: true, inStudySession: false });
      await Promise.resolve();
      expect(refreshes).toBe(1);

      detected = "Asia/Tokyo";
      runner.trigger("return");
      runner.trigger("return");
      gate.resolve(current);
      await flushAsync();

      expect(refreshes).toBe(2);
      expect(notices).toEqual(["Asia/Tokyo"]);
    }

    // 2. Ending study while enabled is false flushes session-end once re-enabled.
    {
      let detected = "America/Los_Angeles";
      let current = makeOverview({ timezone: "America/Los_Angeles", revision: 1 });
      const updated = makeOverview({ timezone: "Asia/Tokyo", revision: 2 });
      let refreshes = 0;
      const notices: string[] = [];

      const runner = createOnlineAutomaticTimezoneRunner({
        userId: "user-1",
        getOverview: () => current,
        ownsLiveSession: () => true,
        refreshOverview: async () => {
          refreshes += 1;
          return current;
        },
        commitOverview: (overview) => {
          current = overview;
        },
        invalidateRoutes: () => undefined,
        onNotice: (tz) => notices.push(tz),
        detectTimezone: () => detected,
        fetch: async () => jsonPreferencesResponse(updated),
        now: () => PINNED_NOW,
        isVisible: () => true,
      });

      runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();
      expect(refreshes).toBe(0);
      expect(notices).toEqual([]);

      detected = "Asia/Tokyo";
      runner.syncState({ enabled: true, inStudySession: true });
      runner.syncState({ enabled: false, inStudySession: true });
      runner.syncState({ enabled: false, inStudySession: false });
      await flushAsync();
      expect(refreshes).toBe(0);
      expect(notices).toEqual([]);

      runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();
      expect(refreshes).toBe(1);
      expect(notices).toEqual(["Asia/Tokyo"]);
    }

    // 3. Hidden tab defers until visible.
    {
      let visible = false;
      const initial = makeOverview({ timezone: "America/Los_Angeles", revision: 1 });
      const updated = makeOverview({ timezone: "Asia/Tokyo", revision: 2 });
      let patches = 0;
      const notices: string[] = [];

      const runner = createOnlineAutomaticTimezoneRunner({
        userId: "user-1",
        getOverview: () => initial,
        ownsLiveSession: () => true,
        refreshOverview: async () => initial,
        commitOverview: () => undefined,
        invalidateRoutes: () => undefined,
        onNotice: (tz) => notices.push(tz),
        detectTimezone: () => "Asia/Tokyo",
        fetch: async () => {
          patches += 1;
          return jsonPreferencesResponse(updated);
        },
        now: () => PINNED_NOW,
        isVisible: () => visible,
      });

      runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();
      expect(runner.isInitialized()).toBe(false);
      expect(patches).toBe(0);

      visible = true;
      runner.trigger("return");
      await flushAsync();
      expect(runner.isInitialized()).toBe(true);
      expect(patches).toBe(1);
      expect(notices).toEqual(["Asia/Tokyo"]);
    }
  });

  test("dispose mid-refresh and mid-PATCH suppresses PATCH, commit, invalidation, notice, deferred follow-ups, and later calls", async () => {
    // 1. dispose() mid-refresh.
    {
      const refreshGate = Promise.withResolvers<CollectionOverviewData | null>();
      const initial = makeOverview({ timezone: "America/Los_Angeles", revision: 1 });
      let refreshes = 0;
      let patches = 0;
      const commits: CollectionOverviewData[] = [];
      let invalidations = 0;
      const notices: string[] = [];

      const runner = createOnlineAutomaticTimezoneRunner({
        userId: "user-1",
        getOverview: () => initial,
        getReplicaRevision: () => 2,
        ownsLiveSession: () => true,
        refreshOverview: async () => {
          refreshes += 1;
          return refreshGate.promise;
        },
        commitOverview: (overview) => commits.push(overview),
        invalidateRoutes: () => {
          invalidations += 1;
        },
        onNotice: (tz) => notices.push(tz),
        detectTimezone: () => "Asia/Tokyo",
        fetch: async () => {
          patches += 1;
          return jsonPreferencesResponse(makeOverview({ timezone: "Asia/Tokyo" }));
        },
        now: () => PINNED_NOW,
        isVisible: () => true,
      });

      runner.syncState({ enabled: true, inStudySession: false });
      await Promise.resolve();
      runner.trigger("return");
      runner.dispose();
      refreshGate.resolve(initial);
      await flushAsync();

      runner.syncState({ enabled: true, inStudySession: false });
      runner.trigger("return");
      await flushAsync();

      expect(refreshes).toBe(1);
      expect(patches).toBe(0);
      expect(commits).toEqual([]);
      expect(invalidations).toBe(0);
      expect(notices).toEqual([]);
    }

    // 2. dispose() mid-PATCH (before response.json()) and during response.json().
    {
      const patchGate = Promise.withResolvers<Response>();
      const initial = makeOverview({ timezone: "America/Los_Angeles", revision: 1 });
      let jsonCalls = 0;
      let patches = 0;
      const commits: CollectionOverviewData[] = [];
      let invalidations = 0;
      const notices: string[] = [];

      const runner = createOnlineAutomaticTimezoneRunner({
        userId: "user-1",
        getOverview: () => initial,
        ownsLiveSession: () => true,
        refreshOverview: async () => initial,
        commitOverview: (overview) => commits.push(overview),
        invalidateRoutes: () => {
          invalidations += 1;
        },
        onNotice: (tz) => notices.push(tz),
        detectTimezone: () => "Asia/Tokyo",
        fetch: () => {
          patches += 1;
          return patchGate.promise;
        },
        now: () => PINNED_NOW,
        isVisible: () => true,
      });

      runner.syncState({ enabled: true, inStudySession: false });
      await Promise.resolve();
      runner.trigger("return");
      runner.dispose();
      patchGate.resolve({
        ok: true,
        json: async () => {
          jsonCalls += 1;
          return {
            collection: { userId: "user-1", timezone: "Asia/Tokyo" },
            overview: makeOverview({ timezone: "Asia/Tokyo" }),
          };
        },
      } as unknown as Response);
      await flushAsync();

      runner.syncState({ enabled: true, inStudySession: false });
      runner.trigger("return");
      await flushAsync();

      expect(patches).toBe(1);
      expect(jsonCalls).toBe(0);
      expect(commits).toEqual([]);
      expect(invalidations).toBe(0);
      expect(notices).toEqual([]);
    }

    // 3. dispose() while response.json() is resolving.
    {
      let jsonStarted = false;
      const jsonGate = Promise.withResolvers<unknown>();
      const initial = makeOverview({ timezone: "America/Los_Angeles", revision: 1 });
      const commits: CollectionOverviewData[] = [];
      let invalidations = 0;
      const notices: string[] = [];

      const runner = createOnlineAutomaticTimezoneRunner({
        userId: "user-1",
        getOverview: () => initial,
        ownsLiveSession: () => true,
        refreshOverview: async () => initial,
        commitOverview: (overview) => commits.push(overview),
        invalidateRoutes: () => {
          invalidations += 1;
        },
        onNotice: (tz) => notices.push(tz),
        detectTimezone: () => "Asia/Tokyo",
        fetch: async () =>
          ({
            ok: true,
            json: () => {
              jsonStarted = true;
              return jsonGate.promise;
            },
          }) as unknown as Response,
        now: () => PINNED_NOW,
        isVisible: () => true,
      });

      runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();
      expect(jsonStarted).toBe(true);
      runner.dispose();
      jsonGate.resolve({
        collection: { userId: "user-1", timezone: "Asia/Tokyo" },
        overview: makeOverview({ timezone: "Asia/Tokyo" }),
      });
      await flushAsync();

      expect(commits).toEqual([]);
      expect(invalidations).toBe(0);
      expect(notices).toEqual([]);
    }
  });
});

describe("createAutomaticTimezoneRunner", () => {
  test("skips onCheck and defers until eligible when study starts or syncing disables before microtask execution", async () => {
    // 1. Study starts before microtask executes.
    {
      let checkCalls = 0;
      const notices: string[] = [];
      const runner = createAutomaticTimezoneRunner({
        isVisible: () => true,
        onNotice: (tz) => notices.push(tz),
        onCheck: async () => {
          checkCalls += 1;
          return "Asia/Tokyo";
        },
      });

      runner.syncState({ enabled: true, inStudySession: false });
      runner.syncState({ enabled: true, inStudySession: true });
      await flushAsync();

      expect(checkCalls).toBe(0);
      expect(notices).toEqual([]);

      runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();

      expect(checkCalls).toBe(1);
      expect(notices).toEqual(["Asia/Tokyo"]);
    }

    // 2. Disabling before microtask executes defers until re-enabled.
    {
      let checkCalls = 0;
      const notices: string[] = [];
      const runner = createAutomaticTimezoneRunner({
        isVisible: () => true,
        onNotice: (tz) => notices.push(tz),
        onCheck: async () => {
          checkCalls += 1;
          return "Asia/Tokyo";
        },
      });

      runner.syncState({ enabled: true, inStudySession: false });
      runner.syncState({ enabled: false, inStudySession: false });
      await flushAsync();

      expect(checkCalls).toBe(0);
      expect(notices).toEqual([]);

      runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();

      expect(checkCalls).toBe(1);
      expect(notices).toEqual(["Asia/Tokyo"]);
    }
  });

  test("suppresses onNotice without duplicate runs on study entry or dispose mid-flight, and queues concurrent triggers", async () => {
    // 1. Study entry while onCheck is in flight suppresses notice and does not duplicate-run.
    {
      const gate = Promise.withResolvers<string | null>();
      let checkCalls = 0;
      const notices: string[] = [];
      const runner = createAutomaticTimezoneRunner({
        isVisible: () => true,
        onNotice: (tz) => notices.push(tz),
        onCheck: async () => {
          checkCalls += 1;
          return gate.promise;
        },
      });

      runner.syncState({ enabled: true, inStudySession: false });
      await Promise.resolve();
      expect(checkCalls).toBe(1);

      runner.syncState({ enabled: true, inStudySession: true });
      gate.resolve("Asia/Tokyo");
      await flushAsync();

      expect(notices).toEqual([]);
      expect(checkCalls).toBe(1);
    }

    // 2. dispose() while onCheck is in flight suppresses notice, drops deferred follow-up, and ignores later triggers.
    {
      const gate = Promise.withResolvers<string | null>();
      let checkCalls = 0;
      const notices: string[] = [];
      const runner = createAutomaticTimezoneRunner({
        isVisible: () => true,
        onNotice: (tz) => notices.push(tz),
        onCheck: async () => {
          checkCalls += 1;
          return gate.promise;
        },
      });

      runner.syncState({ enabled: true, inStudySession: false });
      await Promise.resolve();
      runner.trigger("return");
      runner.dispose();
      gate.resolve("Asia/Tokyo");
      await flushAsync();

      runner.syncState({ enabled: true, inStudySession: false });
      runner.trigger("return");
      await flushAsync();

      expect(notices).toEqual([]);
      expect(checkCalls).toBe(1);
    }

    // 3. Concurrent triggers while in flight queue one follow-up check.
    {
      const gate = Promise.withResolvers<string | null>();
      let checkCalls = 0;
      const notices: string[] = [];
      const runner = createAutomaticTimezoneRunner({
        isVisible: () => true,
        onNotice: (tz) => notices.push(tz),
        onCheck: async () => {
          checkCalls += 1;
          if (checkCalls === 1) return gate.promise;
          return "Asia/Tokyo";
        },
      });

      runner.syncState({ enabled: true, inStudySession: false });
      await Promise.resolve();
      runner.trigger("return");
      runner.trigger("return");
      gate.resolve(null);
      await flushAsync();

      expect(checkCalls).toBe(2);
      expect(notices).toEqual(["Asia/Tokyo"]);
    }
  });
});
