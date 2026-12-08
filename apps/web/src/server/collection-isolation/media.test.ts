import { afterEach, describe, expect, test } from "bun:test";
import { signMediaCapabilityUrl } from "../media-capability";
import {
  type CollectionIds,
  createIsolationWorlds,
  expectIndistinguishableFromMissing,
  expectIndistinguishableFromOwn,
  type IsolationWorld,
  type SeededLearner,
} from "./fixture";

const worlds = createIsolationWorlds();

afterEach(() => worlds.cleanup());

/** The Application Signing Key `createValidLocalEnv` mounts for every test Instance. */
const TEST_SIGNING_KEY = "app-signing-key-distinct-at-least-32-chars-002";

function signedUrl(world: IsolationWorld, learner: SeededLearner, mediaAssetId: string): string {
  const signed = world.harness.runtime.signMediaAssets(learner.viewer, {
    mediaAssetIds: [mediaAssetId],
  });
  if (!signed.ok) throw new Error(signed.error);
  const url = signed.data.urls[mediaAssetId];
  if (!url) throw new Error(`No capability URL for ${mediaAssetId}`);
  return url;
}

/** Fetches a capability URL the way the opaque Card iframe does: no cookies, no session. */
async function fetchMedia(world: IsolationWorld, url: string) {
  const parsed = new URL(url);
  const mediaAssetId = decodeURIComponent(parsed.pathname.split("/").pop() ?? "");
  const response = await world.harness.runtime.serveSignedMediaRequest(
    mediaAssetId,
    new Request(url),
  );
  return {
    status: response.status,
    contentType: response.headers.get("content-type"),
    bytes: new Uint8Array(await response.arrayBuffer()),
  };
}

function withPathAsset(url: string, mediaAssetId: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/api/media/${encodeURIComponent(mediaAssetId)}`;
  return parsed.toString();
}

describe("Media Asset delivery", () => {
  test("each User's capability URL serves their own bytes", async () => {
    const world = await worlds.start();

    for (const learner of [world.alice, world.bob]) {
      const media = await fetchMedia(world, signedUrl(world, learner, learner.ids.mediaAssetId));
      expect(media.status).toBe(200);
      expect(media.bytes).toEqual(learner.mediaBytes);
    }
  });

  test("signing another User's Media Asset issues nothing, exactly as for a missing one", async () => {
    const world = await worlds.start();

    const outcome = (await expectIndistinguishableFromMissing(world, (target) =>
      world.harness.runtime.signMediaAssets(world.alice.viewer, {
        mediaAssetIds: [target.mediaAssetId, world.alice.ids.mediaAssetId],
      }),
    )) as { ok: boolean; data: { urls: Record<string, string> } };

    expect(outcome.ok).toBe(true);
    expect(Object.keys(outcome.data.urls)).toEqual([world.alice.ids.mediaAssetId]);
  });

  test("Alice's capability URL pointed at Bob's Media Asset is refused as for a missing one", async () => {
    const world = await worlds.start();
    const aliceUrl = signedUrl(world, world.alice, world.alice.ids.mediaAssetId);

    const outcome = (await expectIndistinguishableFromMissing(world, (target) =>
      fetchMedia(world, withPathAsset(aliceUrl, target.mediaAssetId)),
    )) as { status: number; bytes: Uint8Array };

    expect(outcome.status).toBe(403);
    expect(outcome.bytes).not.toEqual(world.bob.mediaBytes);
  });

  test("a capability URL claiming to be issued to Bob is refused as for a missing User", async () => {
    const world = await worlds.start();
    const aliceUrl = signedUrl(world, world.alice, world.alice.ids.mediaAssetId);
    const asUser = (userId: string) => {
      const parsed = new URL(aliceUrl);
      parsed.searchParams.set("u", userId);
      return parsed.toString();
    };

    const forBob = await fetchMedia(world, asUser(world.bob.userId));
    const forNobody = await fetchMedia(world, asUser(crypto.randomUUID()));

    expect(forBob).toEqual(forNobody);
    expect(forBob.status).toBe(403);
  });

  test("even a correctly signed URL binding Alice to Bob's Media Asset serves nothing", async () => {
    const world = await worlds.start();
    const mint = (mediaAssetId: string) =>
      signMediaCapabilityUrl({
        origin: "https://study.example.com",
        signingKey: TEST_SIGNING_KEY,
        userId: world.alice.userId,
        sessionId: world.alice.viewer.sessionId,
        mediaAssetId,
      }).url;

    // The positive control: the same signing serves Alice her own Media Asset.
    const own = await fetchMedia(world, mint(world.alice.ids.mediaAssetId));
    expect(own.status).toBe(200);

    const outcome = (await expectIndistinguishableFromMissing(world, (target: CollectionIds) =>
      fetchMedia(world, mint(target.mediaAssetId)),
    )) as { status: number };
    expect(outcome.status).toBe(403);
  });

  test("uploading with another User's Media Asset ID fails as reusing your own, and Bob's bytes stay his", async () => {
    const world = await worlds.start();

    const outcome = (await expectIndistinguishableFromOwn(world, (taken) =>
      world.harness.runtime.uploadMediaAsset(world.alice.viewer, {
        id: taken.mediaAssetId,
        originalFilename: "replacement.txt",
        mimeType: "text/plain",
        bytes: new TextEncoder().encode("replacement"),
      }),
    )) as { ok: boolean };

    expect(outcome.ok).toBe(false);
    const bob = await fetchMedia(world, signedUrl(world, world.bob, world.bob.ids.mediaAssetId));
    expect(bob.bytes).toEqual(world.bob.mediaBytes);
  });
});
