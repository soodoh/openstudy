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

  test("the session answers the study view for the default Deck", async () => {
    const harness = await tracker.start();
    const { cookie } = await harness.signedInUser();
    const response = await harness.call("GET", "/api/study/session", { cookie });
    expect(response.status).toBe(200);
    expect(Object.keys((await response.json()) as object)).toEqual(["session"]);
  });
});
