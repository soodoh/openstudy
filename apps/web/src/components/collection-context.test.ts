import { describe, expect, test } from "bun:test";
import type { CollectionOverviewData } from "../server/runtime-registry";
import { createCollectionOverviewController } from "./collection-context";

function makeOverview(
  collectionId: string,
  revision: number,
  overrides?: { readonly studyDay?: string; readonly buriedCount?: number },
): CollectionOverviewData {
  return {
    collection: {
      id: collectionId,
      revision,
    },
    studyDay: overrides?.studyDay ?? "2026-12-24",
    decks: [
      {
        id: "deck-1",
        buriedCount: overrides?.buriedCount ?? 0,
      },
    ],
  } as unknown as CollectionOverviewData;
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function jsonOverviewResponse(overview: CollectionOverviewData): Response {
  return new Response(JSON.stringify({ overview }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("createCollectionOverviewController", () => {
  test("ignores an in-flight refreshOverview() that resolves after setOverview(newerOverview)", async () => {
    const initial = makeOverview("col-1", 10, { buriedCount: 1 });
    const postUnbury = makeOverview("col-1", 11, { buriedCount: 0 });
    const delayedMount = createDeferred<Response>();
    const commits: CollectionOverviewData[] = [];

    const controller = createCollectionOverviewController({
      initialOverview: initial,
      onChange: (next) => commits.push(next),
      fetch: () => delayedMount.promise,
    });

    const refreshPromise = controller.refreshOverview();
    controller.setOverview(postUnbury);

    delayedMount.resolve(jsonOverviewResponse(initial));
    const returned = await refreshPromise;

    expect(controller.getOverview()).toBe(postUnbury);
    expect(returned).toBe(postUnbury);
    expect(commits).toEqual([postUnbury]);
  });

  test("ignores an older in-flight refreshOverview() that resolves after a newer refreshOverview() at a higher or equal revision", async () => {
    const initial = makeOverview("col-1", 10, { studyDay: "2026-12-24", buriedCount: 1 });
    const rolledOver = makeOverview("col-1", 10, { studyDay: "2026-12-25", buriedCount: 0 });
    const newerRevision = makeOverview("col-1", 11, { studyDay: "2026-12-25", buriedCount: 0 });
    const first = createDeferred<Response>();
    const second = createDeferred<Response>();
    const third = createDeferred<Response>();
    const pending = [first.promise, second.promise, third.promise];
    let callIndex = 0;
    const commits: CollectionOverviewData[] = [];

    const controller = createCollectionOverviewController({
      initialOverview: initial,
      onChange: (next) => commits.push(next),
      fetch: () => pending[callIndex++] as Promise<Response>,
    });

    const firstRefresh = controller.refreshOverview();
    const secondRefresh = controller.refreshOverview();

    second.resolve(jsonOverviewResponse(rolledOver));
    const committedRollover = await secondRefresh;
    expect(committedRollover).toEqual(rolledOver);
    expect(controller.getOverview()).toBe(committedRollover);

    first.resolve(jsonOverviewResponse(initial));
    expect(await firstRefresh).toBe(committedRollover);
    expect(controller.getOverview()).toBe(committedRollover);

    const thirdRefresh = controller.refreshOverview();
    third.resolve(jsonOverviewResponse(newerRevision));
    const committedNewer = await thirdRefresh;
    expect(committedNewer).toEqual(newerRevision);
    expect(controller.getOverview()).toBe(committedNewer);
    expect(commits).toEqual([rolledOver, newerRevision]);
  });

  test("accepts a different Collection and blocks an in-flight refresh from the previous Collection", async () => {
    const col1Initial = makeOverview("col-1", 10);
    const col2 = makeOverview("col-2", 1);
    const col1Refresh = createDeferred<Response>();
    const commits: CollectionOverviewData[] = [];

    const controller = createCollectionOverviewController({
      initialOverview: col1Initial,
      onChange: (next) => commits.push(next),
      fetch: () => col1Refresh.promise,
    });

    const refreshPromise = controller.refreshOverview();
    controller.setOverview(col2);

    col1Refresh.resolve(jsonOverviewResponse(makeOverview("col-1", 12)));
    expect(await refreshPromise).toBe(col2);
    expect(controller.getOverview()).toBe(col2);
    expect(commits).toEqual([col2]);
  });

  test("rejects an older revision from refreshOverview() even without an intervening write", async () => {
    const current = makeOverview("col-1", 10);
    const stale = makeOverview("col-1", 9);
    const commits: CollectionOverviewData[] = [];

    const controller = createCollectionOverviewController({
      initialOverview: current,
      onChange: (next) => commits.push(next),
      fetch: async () => jsonOverviewResponse(stale),
    });

    const returned = await controller.refreshOverview();

    expect(returned).toBe(current);
    expect(controller.getOverview()).toBe(current);
    expect(commits).toEqual([]);
  });

  test("does not let a rejected older setOverview() invalidate a newer in-flight refreshOverview()", async () => {
    const initial = makeOverview("col-1", 10);
    const older = makeOverview("col-1", 9);
    const fresh = makeOverview("col-1", 11);
    const pendingRefresh = createDeferred<Response>();
    const commits: CollectionOverviewData[] = [];

    const controller = createCollectionOverviewController({
      initialOverview: initial,
      onChange: (next) => commits.push(next),
      fetch: () => pendingRefresh.promise,
    });

    const refreshPromise = controller.refreshOverview();
    controller.setOverview(older);
    expect(controller.getOverview()).toBe(initial);

    pendingRefresh.resolve(jsonOverviewResponse(fresh));
    const committed = await refreshPromise;
    expect(committed).toEqual(fresh);
    expect(controller.getOverview()).toBe(committed);
    expect(commits).toEqual([fresh]);
  });

  test("returns the committed overview when a superseded refresh fails, while surfacing unsuperseded failures", async () => {
    const newer = makeOverview("col-1", 5);
    const supersededHttp = createDeferred<Response>();
    const supersededNetwork = createDeferred<Response>();
    const supersededBadJson = createDeferred<Response>();
    const responses = [
      () => supersededHttp.promise,
      () => supersededNetwork.promise,
      () => supersededBadJson.promise,
      async () => new Response("server error", { status: 500 }),
      async () => {
        throw new Error("offline");
      },
    ];
    let index = 0;

    const controller = createCollectionOverviewController({
      initialOverview: null,
      onChange: () => {},
      fetch: () => (responses[index++] as () => Promise<Response>)(),
    });

    const httpPromise = controller.refreshOverview();
    controller.setOverview(newer);
    supersededHttp.resolve(new Response("server error", { status: 500 }));
    expect(await httpPromise).toBe(newer);

    const networkPromise = controller.refreshOverview();
    controller.setOverview(newer);
    supersededNetwork.reject(new Error("aborted"));
    expect(await networkPromise).toBe(newer);

    const badJsonPromise = controller.refreshOverview();
    controller.setOverview(newer);
    supersededBadJson.resolve(new Response("not-json", { status: 200 }));
    expect(await badJsonPromise).toBe(newer);

    expect(await controller.refreshOverview()).toBeNull();
    await expect(controller.refreshOverview()).rejects.toThrow("offline");
  });

  test("tracks the latest in-flight refresh while overview is still null", async () => {
    const first = createDeferred<Response>();
    const second = createDeferred<Response>();
    const loaded = makeOverview("col-1", 3);
    const pending = [first.promise, second.promise];
    let index = 0;

    const controller = createCollectionOverviewController({
      initialOverview: null,
      onChange: () => {},
      fetch: () => pending[index++] as Promise<Response>,
    });

    const firstRefresh = controller.refreshOverview();
    const secondRefresh = controller.refreshOverview();
    expect(controller.getInFlightRefresh()).toBe(secondRefresh);

    first.reject(new Error("superseded failure"));
    expect(await firstRefresh).toBeNull();
    expect(controller.getInFlightRefresh()).toBe(secondRefresh);

    second.resolve(jsonOverviewResponse(loaded));
    expect(await secondRefresh).toEqual(loaded);
    expect(controller.getInFlightRefresh()).toBeNull();
  });
});
