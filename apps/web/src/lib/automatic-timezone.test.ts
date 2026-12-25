import { describe, expect, test } from "bun:test";
import type { CollectionOverviewData } from "../server/runtime-registry";
import {
  type AutomaticTimezoneFetch,
  createAutomaticTimezoneRunner,
  createOnlineAutomaticTimezoneRunner,
  type OnlineAutomaticTimezoneRunnerOptions,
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
  } = {},
): Response {
  const timezone = options.collectionTimezone ?? overview.collection.timezone;
  const userId = options.collectionUserId ?? overview.collection.userId;
  return new Response(JSON.stringify({ collection: { userId, timezone }, overview }), {
    status: options.status ?? 200,
    headers: { "content-type": "application/json" },
  });
}

async function flushAsync(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 10));
}

function createOnlineHarness(
  overrides: Partial<OnlineAutomaticTimezoneRunnerOptions> & {
    readonly initialOverview?: CollectionOverviewData | null;
    readonly updatedOverview?: CollectionOverviewData;
  } = {},
) {
  const initialOverview =
    "initialOverview" in overrides
      ? (overrides.initialOverview ?? null)
      : makeOverview({ timezone: "America/Los_Angeles", revision: 1 });
  const updatedOverview =
    overrides.updatedOverview ?? makeOverview({ timezone: "Asia/Tokyo", revision: 2 });

  const commits: CollectionOverviewData[] = [];
  const notices: string[] = [];
  const requests: Array<{ readonly input: string | URL | Request; readonly init?: RequestInit }> =
    [];
  let refreshCalls = 0;
  let invalidations = 0;

  const customFetch = overrides.fetch;
  const fakeFetch: AutomaticTimezoneFetch = async (input, init) => {
    requests.push({ input, init });
    return customFetch ? customFetch(input, init) : jsonPreferencesResponse(updatedOverview);
  };

  const runner = createOnlineAutomaticTimezoneRunner({
    userId: overrides.userId ?? "user-1",
    getOverview: overrides.getOverview ?? (() => initialOverview),
    getReplicaRevision: overrides.getReplicaRevision,
    ownsLiveSession: overrides.ownsLiveSession ?? (() => true),
    refreshOverview: async () => {
      refreshCalls += 1;
      return overrides.refreshOverview ? overrides.refreshOverview() : initialOverview;
    },
    commitOverview: (overview) => {
      commits.push(overview);
      overrides.commitOverview?.(overview);
    },
    invalidateRoutes: () => {
      invalidations += 1;
      return overrides.invalidateRoutes?.();
    },
    onNotice: (tz) => {
      notices.push(tz);
      overrides.onNotice?.(tz);
    },
    detectTimezone: overrides.detectTimezone ?? (() => "Asia/Tokyo"),
    fetch: fakeFetch,
    now: overrides.now ?? (() => PINNED_NOW),
    createOperationId: overrides.createOperationId,
    isVisible: overrides.isVisible ?? (() => true),
  });

  return {
    runner,
    initialOverview,
    updatedOverview,
    commits,
    notices,
    requests,
    get refreshCalls() {
      return refreshCalls;
    },
    get invalidations() {
      return invalidations;
    },
  };
}

describe("createOnlineAutomaticTimezoneRunner", () => {
  test("skips refreshOverview on open when replica is not ahead, PATCHes preferences, commits overview, invalidates routes, and notifies", async () => {
    const initial = makeOverview({ timezone: "America/Los_Angeles", revision: 5 });
    const updated = makeOverview({ timezone: "Asia/Tokyo", revision: 6 });
    const harness = createOnlineHarness({
      initialOverview: initial,
      updatedOverview: updated,
      getReplicaRevision: () => 5,
      invalidateRoutes: () => Promise.reject(new Error("router busy")),
      createOperationId: () => "op-123",
    });

    harness.runner.syncState({ enabled: true, inStudySession: false });
    await flushAsync();

    expect(harness.refreshCalls).toBe(0);
    expect(harness.requests).toHaveLength(1);
    expect(harness.requests[0]?.input).toBe("/api/collection/preferences");
    expect(harness.requests[0]?.init?.method).toBe("PATCH");
    expect(harness.requests[0]?.init?.credentials).toBe("same-origin");
    expect(JSON.parse(String(harness.requests[0]?.init?.body))).toEqual({
      timezone: "Asia/Tokyo",
      automaticUpdate: true,
      operationId: "op-123",
    });
    expect(harness.commits).toEqual([updated]);
    expect(harness.invalidations).toBe(1);
    expect(harness.notices).toEqual(["Asia/Tokyo"]);
  });

  test("refreshes overview on replicaAhead open, return, and session-end, falling back to latest getOverview on rejected or null refresh", async () => {
    let current = makeOverview({ timezone: "Asia/Tokyo", revision: 5 });
    const updated = makeOverview({ timezone: "Asia/Tokyo", revision: 8 });
    let replicaRevision = 6;
    let refreshMode: "ok" | "reject" | "null" = "ok";
    const refreshLog: string[] = [];

    const harness = createOnlineHarness({
      getOverview: () => current,
      getReplicaRevision: () => replicaRevision,
      updatedOverview: updated,
      refreshOverview: async () => {
        refreshLog.push(refreshMode);
        if (refreshMode === "ok") {
          // Refreshed overview (LA) must supersede initialOverview (Tokyo) so PATCH runs.
          return makeOverview({ timezone: "America/Los_Angeles", revision: 6 });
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
        current = overview;
      },
      invalidateRoutes: async () => "revalidated",
      createOperationId: () => "op-refresh",
    });

    // 1. replicaAhead on "open" triggers refreshOverview() and uses its returned overview over initialOverview.
    harness.runner.syncState({ enabled: true, inStudySession: false });
    await flushAsync();
    expect(refreshLog).toEqual(["ok"]);
    expect(harness.requests).toHaveLength(1);
    expect(harness.notices).toEqual(["Asia/Tokyo"]);

    // 2. "return" always refreshes even when replica is not ahead; rejected refresh falls back to latest getOverview().
    replicaRevision = 1;
    current = makeOverview({ timezone: "Asia/Tokyo", revision: 7 });
    refreshMode = "reject";
    harness.runner.trigger("return");
    await flushAsync();
    expect(refreshLog).toEqual(["ok", "reject"]);
    expect(harness.requests).toHaveLength(2);
    expect(harness.notices).toEqual(["Asia/Tokyo", "Asia/Tokyo"]);

    // 3. "session-end" refreshes; null refresh falls back to latest getOverview().
    current = makeOverview({ timezone: "Asia/Tokyo", revision: 7 });
    refreshMode = "null";
    harness.runner.syncState({ enabled: true, inStudySession: true });
    harness.runner.syncState({ enabled: true, inStudySession: false });
    await flushAsync();
    expect(refreshLog).toEqual(["ok", "reject", "null"]);
    expect(harness.requests).toHaveLength(3);
    expect(harness.notices).toEqual(["Asia/Tokyo", "Asia/Tokyo", "Asia/Tokyo"]);
    expect(harness.commits).toEqual([updated, updated, updated]);
  });

  test("aborts before PATCH if study starts or syncing disables while refreshOverview is in flight, then flushes once eligible", async () => {
    // 1. Study session starts mid-refresh -> aborts before PATCH and flushes on session-end.
    {
      const refreshGate = Promise.withResolvers<CollectionOverviewData | null>();
      const initial = makeOverview({ timezone: "America/Los_Angeles", revision: 1 });
      const updated = makeOverview({ timezone: "Asia/Tokyo", revision: 2 });
      let firstRefresh = true;

      const harness = createOnlineHarness({
        initialOverview: initial,
        updatedOverview: updated,
        getReplicaRevision: () => 2,
        refreshOverview: async () => {
          if (firstRefresh) {
            firstRefresh = false;
            return refreshGate.promise;
          }
          return initial;
        },
      });

      harness.runner.syncState({ enabled: true, inStudySession: false });
      await Promise.resolve();
      expect(harness.refreshCalls).toBe(1);

      harness.runner.syncState({ enabled: true, inStudySession: true });
      refreshGate.resolve(initial);
      await flushAsync();

      expect(harness.requests).toHaveLength(0);
      expect(harness.commits).toEqual([]);
      expect(harness.invalidations).toBe(0);
      expect(harness.notices).toEqual([]);

      harness.runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();

      expect(harness.refreshCalls).toBe(2);
      expect(harness.requests).toHaveLength(1);
      expect(harness.commits).toEqual([updated]);
      expect(harness.invalidations).toBe(1);
      expect(harness.notices).toEqual(["Asia/Tokyo"]);
    }

    // 2. Syncing disables mid-refresh while session is still owned -> aborts before PATCH and flushes once re-enabled.
    {
      const refreshGate = Promise.withResolvers<CollectionOverviewData | null>();
      const initial = makeOverview({ timezone: "America/Los_Angeles", revision: 1 });
      const updated = makeOverview({ timezone: "Asia/Tokyo", revision: 2 });
      let firstRefresh = true;

      const harness = createOnlineHarness({
        initialOverview: initial,
        updatedOverview: updated,
        getReplicaRevision: () => 2,
        ownsLiveSession: () => true,
        refreshOverview: async () => {
          if (firstRefresh) {
            firstRefresh = false;
            return refreshGate.promise;
          }
          return initial;
        },
      });

      harness.runner.syncState({ enabled: true, inStudySession: false });
      await Promise.resolve();
      expect(harness.refreshCalls).toBe(1);

      harness.runner.syncState({ enabled: false, inStudySession: false });
      refreshGate.resolve(initial);
      await flushAsync();

      expect(harness.requests).toHaveLength(0);
      expect(harness.commits).toEqual([]);
      expect(harness.invalidations).toBe(0);
      expect(harness.notices).toEqual([]);

      harness.runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();

      expect(harness.refreshCalls).toBe(2);
      expect(harness.requests).toHaveLength(1);
      expect(harness.commits).toEqual([updated]);
      expect(harness.invalidations).toBe(1);
      expect(harness.notices).toEqual(["Asia/Tokyo"]);
    }
  });

  test("commits overview when study starts or syncing disables mid-PATCH, suppresses invalidation and notice, and does not queue a duplicate retry", async () => {
    // 1. Study starts mid-PATCH.
    {
      const patchGate = Promise.withResolvers<Response>();
      const updated = makeOverview({ timezone: "Asia/Tokyo", revision: 2 });
      const harness = createOnlineHarness({
        updatedOverview: updated,
        fetch: () => patchGate.promise,
      });

      harness.runner.syncState({ enabled: true, inStudySession: false });
      await Promise.resolve();
      expect(harness.requests).toHaveLength(1);

      harness.runner.syncState({ enabled: true, inStudySession: true });
      patchGate.resolve(jsonPreferencesResponse(updated));
      await flushAsync();

      expect(harness.commits).toEqual([updated]);
      expect(harness.invalidations).toBe(0);
      expect(harness.notices).toEqual([]);
      expect(harness.requests).toHaveLength(1);
    }

    // 2. Disabling mid-PATCH and re-enabling must not trigger a duplicate retry either.
    {
      const patchGate = Promise.withResolvers<Response>();
      const updated = makeOverview({ timezone: "Asia/Tokyo", revision: 2 });
      const harness = createOnlineHarness({
        updatedOverview: updated,
        fetch: () => patchGate.promise,
      });

      harness.runner.syncState({ enabled: true, inStudySession: false });
      await Promise.resolve();
      expect(harness.requests).toHaveLength(1);

      harness.runner.syncState({ enabled: false, inStudySession: false });
      patchGate.resolve(jsonPreferencesResponse(updated));
      await flushAsync();

      expect(harness.commits).toEqual([updated]);
      expect(harness.invalidations).toBe(0);
      expect(harness.notices).toEqual([]);

      harness.runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();
      expect(harness.requests).toHaveLength(1);
    }
  });

  test("never commits, invalidates, notifies, or defers on session ownership loss or userId mismatch", async () => {
    // 1. Ownership lost before start -> skips refresh/PATCH and does not defer a retry.
    {
      let owns = false;
      const harness = createOnlineHarness({
        getReplicaRevision: () => 5,
        ownsLiveSession: () => owns,
      });

      harness.runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();
      expect(harness.refreshCalls).toBe(0);
      expect(harness.requests).toHaveLength(0);

      owns = true;
      harness.runner.syncState({ enabled: false, inStudySession: false });
      harness.runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();
      expect(harness.refreshCalls).toBe(0);
      expect(harness.requests).toHaveLength(0);
    }

    // 2. Ownership lost mid-refresh (even when enabled also flips false) -> aborts without queueing a deferred retry.
    {
      let owns = true;
      const refreshGate = Promise.withResolvers<CollectionOverviewData | null>();
      const initial = makeOverview({ timezone: "America/Los_Angeles", revision: 1 });
      let firstRefresh = true;
      const harness = createOnlineHarness({
        initialOverview: initial,
        getReplicaRevision: () => 2,
        ownsLiveSession: () => owns,
        refreshOverview: async () => {
          if (firstRefresh) {
            firstRefresh = false;
            return refreshGate.promise;
          }
          return initial;
        },
      });

      harness.runner.syncState({ enabled: true, inStudySession: false });
      await Promise.resolve();
      expect(harness.refreshCalls).toBe(1);

      owns = false;
      harness.runner.syncState({ enabled: false, inStudySession: false });
      refreshGate.resolve(initial);
      await flushAsync();
      expect(harness.requests).toHaveLength(0);

      // Re-acquiring session and re-enabling must NOT fire a deferred retry from the lost session.
      owns = true;
      harness.runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();
      expect(harness.refreshCalls).toBe(1);
      expect(harness.requests).toHaveLength(0);
      expect(harness.commits).toEqual([]);
      expect(harness.invalidations).toBe(0);
      expect(harness.notices).toEqual([]);
    }

    // 3. Ownership lost mid-PATCH before response.json() -> skips JSON parse, commit, invalidation, and notice.
    {
      let owns = true;
      const patchGate = Promise.withResolvers<Response>();
      let jsonCalls = 0;
      const harness = createOnlineHarness({
        ownsLiveSession: () => owns,
        fetch: () => patchGate.promise,
      });

      harness.runner.syncState({ enabled: true, inStudySession: false });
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
      expect(harness.commits).toEqual([]);
      expect(harness.invalidations).toBe(0);
      expect(harness.notices).toEqual([]);
    }

    // 4. Ownership lost while response.json() is resolving -> never commits, invalidates, or notifies.
    {
      let owns = true;
      let jsonStarted = false;
      const jsonGate = Promise.withResolvers<unknown>();
      const harness = createOnlineHarness({
        ownsLiveSession: () => owns,
        fetch: async () =>
          ({
            ok: true,
            json: () => {
              jsonStarted = true;
              return jsonGate.promise;
            },
          }) as unknown as Response,
      });

      harness.runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();
      expect(jsonStarted).toBe(true);
      owns = false;
      jsonGate.resolve({
        collection: { userId: "user-1", timezone: "Asia/Tokyo" },
        overview: makeOverview({ timezone: "Asia/Tokyo" }),
      });
      await flushAsync();
      expect(harness.commits).toEqual([]);
      expect(harness.invalidations).toBe(0);
      expect(harness.notices).toEqual([]);
    }

    // 5. userId mismatch on overview -> sends no PATCH.
    {
      const harness = createOnlineHarness({
        initialOverview: makeOverview({ userId: "user-2", timezone: "America/Los_Angeles" }),
      });

      harness.runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();
      expect(harness.requests).toHaveLength(0);
      expect(harness.commits).toEqual([]);
      expect(harness.invalidations).toBe(0);
      expect(harness.notices).toEqual([]);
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
      const harness = createOnlineHarness({
        fetch: async () =>
          new Response(JSON.stringify(responseBody), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      });

      harness.runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();
      expect(harness.requests).toHaveLength(1);
      expect(harness.commits).toEqual([]);
      expect(harness.invalidations).toBe(0);
      expect(harness.notices).toEqual([]);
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
      const harness = createOnlineHarness({
        initialOverview: scenario.overview,
        detectTimezone: () => scenario.detected,
      });

      harness.runner.syncState({ enabled: true, inStudySession: false });
      harness.runner.trigger("return");
      await flushAsync();
      expect(harness.requests, scenario.label).toHaveLength(0);
      expect(harness.commits, scenario.label).toEqual([]);
      expect(harness.invalidations, scenario.label).toBe(0);
      expect(harness.notices, scenario.label).toEqual([]);
      if (scenario.expectRefreshOnReturn === false) {
        expect(harness.refreshCalls, scenario.label).toBe(0);
      }
    }

    // Non-OK response skips commit, invalidation, and notice.
    {
      const harness = createOnlineHarness({
        fetch: async () =>
          jsonPreferencesResponse(makeOverview({ timezone: "Asia/Tokyo" }), { status: 500 }),
      });

      harness.runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();
      expect(harness.commits).toEqual([]);
      expect(harness.invalidations).toBe(0);
      expect(harness.notices).toEqual([]);
    }

    // 200 response where server kept original timezone (e.g. Automatic turned off on server) commits overview without invalidating or notifying.
    {
      const serverFixedOverview = makeOverview({
        timezone: "America/Los_Angeles",
        timezoneAutomatic: false,
        revision: 9,
      });
      const harness = createOnlineHarness({
        initialOverview: makeOverview({ timezone: "America/Los_Angeles", revision: 8 }),
        fetch: async () =>
          jsonPreferencesResponse(serverFixedOverview, {
            status: 200,
            collectionTimezone: "America/Los_Angeles",
          }),
      });

      harness.runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();
      expect(harness.commits).toEqual([serverFixedOverview]);
      expect(harness.invalidations).toBe(0);
      expect(harness.notices).toEqual([]);
    }
  });

  test("queues triggers arriving in flight, flushes session-end once re-enabled, and defers while tab is hidden", async () => {
    // 1. Trigger arriving while in flight queues one follow-up instead of dropping.
    {
      const gate = Promise.withResolvers<CollectionOverviewData | null>();
      let detected = "America/Los_Angeles";
      let current = makeOverview({ timezone: "America/Los_Angeles", revision: 1 });
      let firstRefresh = true;
      const harness = createOnlineHarness({
        getOverview: () => current,
        getReplicaRevision: () => 2,
        refreshOverview: async () => {
          if (firstRefresh) {
            firstRefresh = false;
            return gate.promise;
          }
          return current;
        },
        commitOverview: (overview) => {
          current = overview;
        },
        detectTimezone: () => detected,
      });

      harness.runner.syncState({ enabled: true, inStudySession: false });
      await Promise.resolve();
      expect(harness.refreshCalls).toBe(1);

      detected = "Asia/Tokyo";
      harness.runner.trigger("return");
      harness.runner.trigger("return");
      gate.resolve(current);
      await flushAsync();

      expect(harness.refreshCalls).toBe(2);
      expect(harness.notices).toEqual(["Asia/Tokyo"]);
    }

    // 2. Ending study while enabled is false flushes session-end once re-enabled.
    {
      let detected = "America/Los_Angeles";
      let current = makeOverview({ timezone: "America/Los_Angeles", revision: 1 });
      const harness = createOnlineHarness({
        getOverview: () => current,
        refreshOverview: async () => current,
        commitOverview: (overview) => {
          current = overview;
        },
        detectTimezone: () => detected,
      });

      harness.runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();
      expect(harness.refreshCalls).toBe(0);
      expect(harness.notices).toEqual([]);

      detected = "Asia/Tokyo";
      harness.runner.syncState({ enabled: true, inStudySession: true });
      harness.runner.syncState({ enabled: false, inStudySession: true });
      harness.runner.syncState({ enabled: false, inStudySession: false });
      await flushAsync();
      expect(harness.refreshCalls).toBe(0);
      expect(harness.notices).toEqual([]);

      harness.runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();
      expect(harness.refreshCalls).toBe(1);
      expect(harness.notices).toEqual(["Asia/Tokyo"]);
    }

    // 3. Hidden tab defers until visible.
    {
      let visible = false;
      const harness = createOnlineHarness({
        isVisible: () => visible,
      });

      harness.runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();
      expect(harness.runner.isInitialized()).toBe(false);
      expect(harness.requests).toHaveLength(0);

      visible = true;
      harness.runner.trigger("return");
      await flushAsync();
      expect(harness.runner.isInitialized()).toBe(true);
      expect(harness.requests).toHaveLength(1);
      expect(harness.notices).toEqual(["Asia/Tokyo"]);
    }
  });

  test("dispose mid-refresh and mid-PATCH suppresses PATCH, commit, invalidation, notice, deferred follow-ups, and later calls", async () => {
    // 1. dispose() mid-refresh.
    {
      const refreshGate = Promise.withResolvers<CollectionOverviewData | null>();
      const initial = makeOverview({ timezone: "America/Los_Angeles", revision: 1 });
      const harness = createOnlineHarness({
        initialOverview: initial,
        getReplicaRevision: () => 2,
        refreshOverview: () => refreshGate.promise,
      });

      harness.runner.syncState({ enabled: true, inStudySession: false });
      await Promise.resolve();
      harness.runner.trigger("return");
      harness.runner.dispose();
      refreshGate.resolve(initial);
      await flushAsync();

      harness.runner.syncState({ enabled: true, inStudySession: false });
      harness.runner.trigger("return");
      await flushAsync();

      expect(harness.refreshCalls).toBe(1);
      expect(harness.requests).toHaveLength(0);
      expect(harness.commits).toEqual([]);
      expect(harness.invalidations).toBe(0);
      expect(harness.notices).toEqual([]);
    }

    // 2. dispose() mid-PATCH (before response.json()).
    {
      const patchGate = Promise.withResolvers<Response>();
      let jsonCalls = 0;
      const harness = createOnlineHarness({
        fetch: () => patchGate.promise,
      });

      harness.runner.syncState({ enabled: true, inStudySession: false });
      await Promise.resolve();
      harness.runner.trigger("return");
      harness.runner.dispose();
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

      harness.runner.syncState({ enabled: true, inStudySession: false });
      harness.runner.trigger("return");
      await flushAsync();

      expect(harness.requests).toHaveLength(1);
      expect(jsonCalls).toBe(0);
      expect(harness.commits).toEqual([]);
      expect(harness.invalidations).toBe(0);
      expect(harness.notices).toEqual([]);
    }

    // 3. dispose() while response.json() is resolving.
    {
      let jsonStarted = false;
      const jsonGate = Promise.withResolvers<unknown>();
      const harness = createOnlineHarness({
        fetch: async () =>
          ({
            ok: true,
            json: () => {
              jsonStarted = true;
              return jsonGate.promise;
            },
          }) as unknown as Response,
      });

      harness.runner.syncState({ enabled: true, inStudySession: false });
      await flushAsync();
      expect(jsonStarted).toBe(true);
      harness.runner.dispose();
      jsonGate.resolve({
        collection: { userId: "user-1", timezone: "Asia/Tokyo" },
        overview: makeOverview({ timezone: "Asia/Tokyo" }),
      });
      await flushAsync();

      expect(harness.commits).toEqual([]);
      expect(harness.invalidations).toBe(0);
      expect(harness.notices).toEqual([]);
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
