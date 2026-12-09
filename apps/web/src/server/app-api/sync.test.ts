import { afterEach, describe, expect, test } from "bun:test";
import { OFFLINE_NOTE_EDIT_HEADER, OFFLINE_SYNC_USER_HEADER } from "@openstudy/domain";
import { createAppApiHarnessTracker } from "./test-harness";

/**
 * The offline sync routes' status order at the route boundary: 503, 403 (origin, GETs too),
 * 401, 412 (replica User) before the body, then 400. See "Upload status contract" in
 * docs/web-runtime/offline-pending-changes.md.
 */
const tracker = createAppApiHarnessTracker("openstudy-app-api-sync-test-");

afterEach(() => tracker.cleanup());

const UPLOADS = [
  "/api/collection/sync",
  "/api/collection/snapshot",
  "/api/collection/sync/media",
] as const;

async function answer(response: Response) {
  return { status: response.status, body: await response.json() };
}

describe("offline sync routes", () => {
  test("a not-ready Instance answers 503 to every sync route, before the origin", async () => {
    const harness = await tracker.start();
    tracker.registerUnreadyRuntime();
    for (const path of UPLOADS) {
      expect((await harness.call("POST", path, { body: "{", crossOrigin: true })).status).toBe(503);
    }
    for (const path of ["/api/collection/sync", "/api/collection/snapshot"]) {
      expect((await harness.call("GET", path, { crossOrigin: true })).status).toBe(503);
    }
  });

  test("the pull and the snapshot verify the origin even though they are GETs", async () => {
    const harness = await tracker.start();
    const { cookie } = await harness.signedInUser();
    for (const path of ["/api/collection/sync", "/api/collection/snapshot"]) {
      expect(await answer(await harness.call("GET", path, { cookie, crossOrigin: true }))).toEqual({
        status: 403,
        body: { error: "Cross-origin request rejected." },
      });
    }
  });

  test("an upload checks the replica's User (412) before it reads the body", async () => {
    const harness = await tracker.start();
    const { cookie } = await harness.signedInUser();
    for (const path of UPLOADS) {
      const mismatched: Record<string, string>[] = [{}, { [OFFLINE_SYNC_USER_HEADER]: "x" }];
      for (const headers of mismatched) {
        expect(
          await answer(await harness.call("POST", path, { cookie, headers, body: "{" })),
        ).toEqual({ status: 412, body: { error: "Offline sync does not match the active User." } });
      }
    }
  });

  test("an upload from the session's own replica answers 400 for a body it cannot read", async () => {
    const harness = await tracker.start();
    const { userId, cookie } = await harness.signedInUser();
    const headers = { [OFFLINE_SYNC_USER_HEADER]: userId };
    for (const path of ["/api/collection/sync", "/api/collection/snapshot"]) {
      expect(
        await answer(await harness.call("POST", path, { cookie, headers, body: "{" })),
      ).toEqual({ status: 400, body: { error: "Invalid JSON payload." } });
    }
    expect(
      await answer(
        await harness.call("POST", "/api/collection/sync/media", { cookie, headers, body: "{" }),
      ),
    ).toEqual({
      status: 415,
      body: { error: "Media Asset uploads must use multipart/form-data with a file field." },
    });

    const form = new FormData();
    form.set("file", new File([new Uint8Array([1])], "a.png", { type: "image/png" }));
    form.set("change", "{");
    expect(
      await answer(
        await harness.call("POST", "/api/collection/sync/media", { cookie, headers, body: form }),
      ),
    ).toEqual({ status: 400, body: { error: "Invalid offline Media Asset upload." } });
  });

  test("the snapshot marks a ready Instance as accepting offline Note edits", async () => {
    const harness = await tracker.start();
    const { cookie } = await harness.signedInUser();
    const response = await harness.call("GET", "/api/collection/snapshot", { cookie });
    expect(response.status).toBe(200);
    expect(response.headers.get(OFFLINE_NOTE_EDIT_HEADER)).toBe("1");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  test("an upload is the only raw-command ingress, and it refuses anything but a Pending Change", async () => {
    const harness = await tracker.start();
    const { userId, cookie } = await harness.signedInUser();
    const collection = harness.actAs(userId).collection;
    const before = collection.getCollectionSnapshot();
    if (!before.ok) throw new Error(before.error);
    const { cursor } = before.data;
    const scheduling = before.data.cards[0]?.scheduling ?? null;
    const reviewRecord = {
      version: 1,
      operationId: "sync-review-record",
      collectionId: cursor.collectionId,
      baseRevision: cursor.revision,
      syncEpoch: cursor.syncEpoch,
      dependsOn: [],
      command: {
        type: "review.record",
        payload: {
          id: "review-injected",
          cardId: "card-x",
          attemptId: null,
          reviewedAt: 1,
          studyDay: "2026-01-01",
          kind: "review",
          rating: 4,
          durationMs: 0,
          cardStateBefore: "new",
          scheduledDaysBefore: null,
          elapsedDays: null,
          stateBefore: { scheduling, buriedSiblingIds: [], addedLeechTag: false },
          nextScheduling: scheduling,
        },
      },
    };

    expect(
      await answer(
        await harness.call("POST", "/api/collection/sync", {
          cookie,
          headers: { [OFFLINE_SYNC_USER_HEADER]: userId },
          json: reviewRecord,
        }),
      ),
    ).toEqual({
      status: 400,
      body: { error: "Unsupported Pending Change.", code: "INVALID_COMMAND" },
    });
    const after = collection.getCollectionSnapshot();
    if (!after.ok) throw new Error(after.error);
    expect(after.data.cursor).toEqual(cursor);
  });
});
