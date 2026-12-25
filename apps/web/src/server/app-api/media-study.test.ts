import { afterEach, describe, expect, test } from "bun:test";
import { OFFLINE_SYNC_USER_HEADER } from "@openstudy/domain";
import { createAppApiHarnessTracker } from "./test-harness";

const tracker = createAppApiHarnessTracker("openstudy-app-api-media-study-test-");

afterEach(() => tracker.cleanup());

async function answer(response: Response) {
  return { status: response.status, body: await response.json() };
}

describe("Media Asset routes", () => {
  test("signing checks the replica's User only when the replica header is sent", async () => {
    const harness = await tracker.start();
    const { cookie } = await harness.signedInUser();
    expect(
      await answer(
        await harness.call("POST", "/api/media/sign", {
          cookie,
          headers: { [OFFLINE_SYNC_USER_HEADER]: "someone-else" },
          json: { mediaAssetIds: [] },
        }),
      ),
    ).toEqual({ status: 412, body: { error: "Offline sync does not match the active User." } });
    expect(
      await answer(
        await harness.call("POST", "/api/media/sign", { cookie, json: { mediaAssetIds: [1] } }),
      ),
    ).toEqual({ status: 400, body: { error: "mediaAssetIds must be an array of strings." } });
  });

  test("an upload must be multipart with a file, and a stored one can be deleted", async () => {
    const harness = await tracker.start();
    const { cookie } = await harness.signedInUser();
    expect((await harness.call("POST", "/api/media", { cookie, json: {} })).status).toBe(415);

    const form = new FormData();
    form.set("file", new File([new Uint8Array([137, 80, 78, 71])], "a.png", { type: "image/png" }));
    form.set("id", "media-1");
    const uploaded = await harness.call("POST", "/api/media", { cookie, body: form });
    expect(uploaded.status).toBe(201);
    expect(Object.keys((await uploaded.json()) as object)).toEqual([
      "mediaAsset",
      "uri",
      "url",
      "expiresAt",
      "receipt",
    ]);

    const deleted = await harness.call("DELETE", "/api/media/media-1?operationId=%20op-1%20", {
      cookie,
    });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toMatchObject({
      mediaAssetId: "media-1",
      receipt: { operationId: "op-1" },
    });
  });

  test("a signed read needs no session and refuses an unsigned URL", async () => {
    const harness = await tracker.start();
    const response = await harness.call("GET", "/api/media/media-1");
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).not.toBe(401);
  });
});

describe("study routes", () => {
  test("rating checks the target, the Card, then the rating", async () => {
    const harness = await tracker.start();
    const { cookie } = await harness.signedInUser();
    const rate = (json: unknown) => harness.call("POST", "/api/study/rate", { cookie, json });
    expect(await answer(await rate({}))).toEqual({
      status: 400,
      body: { error: "deckId or filteredDeckId is required." },
    });
    expect(await answer(await rate({ deckId: " d " }))).toEqual({
      status: 400,
      body: { error: "cardId is required." },
    });
    expect(await answer(await rate({ deckId: "d", cardId: "c", rating: 5 }))).toEqual({
      status: 400,
      body: { error: "rating must be 1, 2, 3, or 4." },
    });
  });

  test("the Instance schedules a rating: injected outcomes are ignored, and a retry replays", async () => {
    const harness = await tracker.start();
    const { userId, cookie } = await harness.signedInUser();
    const collection = harness.actAs(userId).collection;
    const overview = collection.getCollectionOverview();
    if (!overview.ok) throw new Error(overview.error);
    const basic = overview.data.noteTypes.find((noteType) => noteType.builtInKind === "basic");
    if (!basic) throw new Error("Expected Basic");
    const created = await collection.createStandardNote({
      id: crypto.randomUUID(),
      noteTypeId: basic.id,
      deckId: overview.data.defaultDeckId,
      fields: { Front: "Q", Back: "A" },
      tags: [],
    });
    if (!created.ok) throw new Error(created.error);
    const cardId = created.data.generatedCards[0]?.id;
    const startedAt = Date.now();
    const injected = { dueDay: "2099-01-01", dueAt: 4_070_908_800_000, lastReviewAt: 1 };
    const json = {
      deckId: overview.data.defaultDeckId,
      cardId,
      rating: 3,
      durationMs: 1_000,
      operationId: "op-rate-once",
      nextScheduling: injected,
      reviewedAt: 1,
    };

    const first = await harness.call("POST", "/api/study/rate", { cookie, json });
    expect(first.status).toBe(201);
    const { rate } = (await first.json()) as {
      rate: { reviewId: string; nextScheduling: Record<string, unknown> };
    };
    expect(rate.nextScheduling).not.toMatchObject({ dueDay: injected.dueDay });
    expect(rate.nextScheduling.lastReviewAt).toBeGreaterThanOrEqual(startedAt);
    const snapshot = collection.getCollectionSnapshot();
    if (!snapshot.ok) throw new Error(snapshot.error);
    expect(snapshot.data.cards.find(({ id }) => id === cardId)?.scheduling).toEqual(
      rate.nextScheduling as never,
    );

    const retry = await harness.call("POST", "/api/study/rate", { cookie, json });
    expect(retry.status).toBe(200);
    const replayed = (await retry.json()) as { rate: { reviewId: string } };
    expect(replayed.rate).toMatchObject({
      reviewId: rate.reviewId,
      nextScheduling: rate.nextScheduling,
    });
  });

  test("rating a Card that is no longer due answers 409 CARD_NOT_ELIGIBLE and writes nothing", async () => {
    const harness = await tracker.start();
    const { userId, cookie } = await harness.signedInUser();
    const collection = harness.actAs(userId).collection;
    const overview = collection.getCollectionOverview();
    if (!overview.ok) throw new Error(overview.error);
    const basic = overview.data.noteTypes.find((noteType) => noteType.builtInKind === "basic");
    if (!basic) throw new Error("Expected Basic");
    const created = await collection.createStandardNote({
      id: crypto.randomUUID(),
      noteTypeId: basic.id,
      deckId: overview.data.defaultDeckId,
      fields: { Front: "Q", Back: "A" },
      tags: [],
    });
    if (!created.ok) throw new Error(created.error);
    const cardId = created.data.generatedCards[0]?.id;
    const json = { deckId: overview.data.defaultDeckId, cardId, rating: 4, durationMs: 1_000 };

    const first = await harness.call("POST", "/api/study/rate", {
      cookie,
      json: { ...json, operationId: "op-tab-one" },
    });
    expect(first.status).toBe(201);
    const before = collection.getCollectionSnapshot();
    if (!before.ok) throw new Error(before.error);

    // A second tab still shows the Card the first tab answered.
    const stale = await harness.call("POST", "/api/study/rate", {
      cookie,
      json: { ...json, operationId: "op-tab-two" },
    });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: "CARD_NOT_ELIGIBLE" });
    const after = collection.getCollectionSnapshot();
    if (!after.ok) throw new Error(after.error);
    expect(after.data.cursor.revision).toBe(before.data.cursor.revision);
    expect(after.data.cards.find(({ id }) => id === cardId)?.scheduling).toEqual(
      before.data.cards.find(({ id }) => id === cardId)?.scheduling as never,
    );
  });

  test("the session answers the study view for the default Deck and forwards admittedCardId", async () => {
    const harness = await tracker.start();
    const { userId, cookie } = await harness.signedInUser();
    const response = await harness.call("GET", "/api/study/session", { cookie });
    expect(response.status).toBe(200);
    expect(Object.keys((await response.json()) as object)).toEqual(["session"]);

    const collection = harness.actAs(userId).collection;
    // Keep the 10-minute Good step intraday (learn_ahead) even near the default 04:00 UTC rollover.
    const rollover = await collection.updateCollectionPreferences({
      dayRolloverHour: (new Date().getUTCHours() + 12) % 24,
      operationId: "op-admitted-param-rollover",
    });
    if (!rollover.ok) throw new Error(rollover.error);
    const overview = collection.getCollectionOverview();
    if (!overview.ok) throw new Error(overview.error);
    const basic = overview.data.noteTypes.find((noteType) => noteType.builtInKind === "basic");
    if (!basic) throw new Error("Expected Basic");
    const first = await collection.createStandardNote({
      id: crypto.randomUUID(),
      noteTypeId: basic.id,
      deckId: overview.data.defaultDeckId,
      fields: { Front: "First", Back: "A" },
      tags: [],
    });
    if (!first.ok) throw new Error(first.error);
    const firstCardId = first.data.generatedCards[0]?.id;
    if (!firstCardId) throw new Error("Expected first card");
    const rated = await harness.call("POST", "/api/study/rate", {
      cookie,
      json: {
        deckId: overview.data.defaultDeckId,
        cardId: firstCardId,
        rating: 3,
        durationMs: 1_000,
        operationId: "op-admitted-param-learn-ahead",
      },
    });
    expect(rated.status).toBe(201);
    const second = await collection.createStandardNote({
      id: crypto.randomUUID(),
      noteTypeId: basic.id,
      deckId: overview.data.defaultDeckId,
      fields: { Front: "Second", Back: "B" },
      tags: [],
    });
    if (!second.ok) throw new Error(second.error);
    const pinned = await harness.call(
      "GET",
      `/api/study/session?deckId=${encodeURIComponent(overview.data.defaultDeckId)}&admittedCardId=${encodeURIComponent(firstCardId)}`,
      { cookie },
    );
    expect(pinned.status).toBe(200);
    const pinnedBody = (await pinned.json()) as { session: { card: { cardId: string } | null } };
    expect(pinnedBody.session.card?.cardId).toBe(firstCardId);
  });
});
