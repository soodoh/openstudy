import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createPublicApiHarnessTracker, type PublicApiHarness } from "./test-harness";

const harnesses = createPublicApiHarnessTracker("openstudy-public-api-media-delete-");

afterEach(() => {
  harnesses.cleanup();
});

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0x7f,
]);

async function uploadMedia(harness: PublicApiHarness, userId: string, id: string): Promise<void> {
  const result = await harness.runtime.uploadMediaAsset(
    { userId, sessionId: "test-session" },
    {
      id,
      originalFilename: "diagram.png",
      mimeType: "image/png",
      bytes: PNG_BYTES,
    },
  );
  if (!result.ok) throw new Error(result.error);
}

function basicNoteType(harness: PublicApiHarness, userId: string) {
  const overview = harness.runtime.getNoteTypesOverview({ userId, sessionId: "test-session" });
  if (!overview.ok) throw new Error(overview.error);
  const noteType = overview.data.noteTypes.find((candidate) => candidate.builtInKind === "basic");
  const deckId = overview.data.activeDecks[0]?.id;
  if (!noteType || !deckId) throw new Error("The seeded Collection has no Basic Note Type.");
  return { noteType, deckId };
}

async function createNoteReferencing(
  harness: PublicApiHarness,
  userId: string,
  noteId: string,
  mediaAssetId: string,
): Promise<void> {
  const { noteType, deckId } = basicNoteType(harness, userId);
  const created = await harness.runtime.createStandardNote(userId, {
    id: noteId,
    noteTypeId: noteType.id,
    deckId,
    fields: { Front: `<img src="openstudy-media://${mediaAssetId}">`, Back: "Back" },
    tags: [],
  });
  if (!created.ok) throw new Error(created.error);
}

/** Ways an asset stays referenced; each must block deletion. */
const REFERENCES = [
  [
    "an active Note",
    async (harness: PublicApiHarness, userId: string, id: string) => {
      await createNoteReferencing(harness, userId, "note-secret-active", id);
    },
  ],
  [
    "a trashed Note",
    async (harness: PublicApiHarness, userId: string, id: string) => {
      await createNoteReferencing(harness, userId, "note-secret-trashed", id);
      const trashed = harness.runtime.trashNote(userId, { noteId: "note-secret-trashed" });
      if (!trashed.ok) throw new Error(trashed.error);
    },
  ],
  [
    "a Note Type's CSS",
    async (harness: PublicApiHarness, userId: string, id: string) => {
      const { noteType } = basicNoteType(harness, userId);
      const updated = harness.runtime.updateNoteType(userId, {
        noteTypeId: noteType.id,
        css: `.card { background: url("openstudy-media://${id}"); }`,
      });
      if (!updated.ok) throw new Error(updated.error);
    },
  ],
] as const;

async function etagOf(harness: PublicApiHarness, secret: string, id: string): Promise<string> {
  const response = await harness.request(`/media/${id}`, { token: secret });
  const etag = response.headers.get("etag");
  if (response.status !== 200 || !etag) throw new Error(`GET /media/${id}: ${response.status}`);
  return etag;
}

describe("DELETE /api/v1/media/{id}", () => {
  test("deletes an unreferenced Media Asset; afterwards its metadata and content are 404", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    await uploadMedia(harness, alice, "media-unused");
    const { secret } = harness.mintToken(alice, ["media:delete"]);
    const etag = await etagOf(harness, secret, "media-unused");

    const response = await harness.request("/media/media-unused", {
      method: "DELETE",
      token: secret,
      headers: { "if-match": etag },
    });

    expect(response.status).toBe(204);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe("");
    const metadata = await harness.request("/media/media-unused", { token: secret });
    expect(metadata.status).toBe(404);
    const content = await harness.request("/media/media-unused/content", { token: secret });
    expect(content.status).toBe(404);
    const collectionId = harness.runtime.getUserCollection(alice)?.id ?? "";
    expect(existsSync(join(harness.dataDir, "media", collectionId, "media-unused"))).toBe(false);
  });

  test.each([
    ["missing", undefined],
    ["blank", " "],
    ["*", "*"],
  ] as const)("428 when If-Match is %s, and nothing is deleted", async (_label, ifMatch) => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    await uploadMedia(harness, alice, "media-unused");
    const { secret } = harness.mintToken(alice, ["media:delete"]);

    const response = await harness.request("/media/media-unused", {
      method: "DELETE",
      token: secret,
      headers: ifMatch === undefined ? {} : { "if-match": ifMatch },
    });

    expect(response.status).toBe(428);
    expect((await response.json()).code).toBe("precondition_required");
    expect((await harness.request("/media/media-unused", { token: secret })).status).toBe(200);
  });

  test("412 when If-Match is not the asset's strong ETag, and nothing is deleted", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    await uploadMedia(harness, alice, "media-unused");
    await uploadMedia(harness, alice, "media-other");
    const { secret } = harness.mintToken(alice, ["media:delete"]);
    const etag = await etagOf(harness, secret, "media-unused");
    const otherEtag = await etagOf(harness, secret, "media-other");

    for (const ifMatch of [otherEtag, `W/${etag}`, "not-an-etag"]) {
      const response = await harness.request("/media/media-unused", {
        method: "DELETE",
        token: secret,
        headers: { "if-match": ifMatch },
      });
      expect(response.status).toBe(412);
      expect((await response.json()).code).toBe("precondition_failed");
    }
    expect((await harness.request("/media/media-unused", { token: secret })).status).toBe(200);
  });

  test.each([["media:write"], ["media:read"], ["notes:delete"]] as const)(
    "403 for a PAT with only %s, and nothing is deleted",
    async (scope) => {
      const harness = await harnesses.start();
      const alice = await harness.seedUser();
      await uploadMedia(harness, alice, "media-unused");
      const reader = harness.mintToken(alice, ["media:read"]).secret;
      const etag = await etagOf(harness, reader, "media-unused");
      const { secret } = harness.mintToken(alice, [scope]);

      const response = await harness.request("/media/media-unused", {
        method: "DELETE",
        token: secret,
        headers: { "if-match": etag },
      });

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        code: "insufficient_scope",
        requiredScopes: ["media:delete"],
      });
      expect((await harness.request("/media/media-unused", { token: reader })).status).toBe(200);
    },
  );

  test("the same 404 for a missing ID and another Collection's asset, which is kept", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const bob = await harness.seedUser();
    await uploadMedia(harness, bob, "media-bob");
    const bobReader = harness.mintToken(bob, ["media:read"]).secret;
    const etag = await etagOf(harness, bobReader, "media-bob");
    const { secret } = harness.mintToken(alice, ["media:delete"]);

    const bodies: unknown[] = [];
    for (const id of ["media-bob", "media-missing", "%2E%2E"]) {
      const response = await harness.request(`/media/${id}`, {
        method: "DELETE",
        token: secret,
        headers: { "if-match": etag },
      });
      expect(response.status).toBe(404);
      bodies.push(await response.json());
    }

    expect(bodies[1]).toEqual(bodies[0]);
    expect(bodies[2]).toEqual(bodies[0]);
    expect((await harness.request("/media/media-bob", { token: bobReader })).status).toBe(200);
  });

  test("two concurrent deletes with the same ETag: one 204, then the shared 404", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    await uploadMedia(harness, alice, "media-unused");
    const { secret } = harness.mintToken(alice, ["media:delete"]);
    const etag = await etagOf(harness, secret, "media-unused");
    const remove = () =>
      harness.request("/media/media-unused", {
        method: "DELETE",
        token: secret,
        headers: { "if-match": etag },
      });

    const statuses = (await Promise.all([remove(), remove()])).map((r) => r.status).sort();

    expect(statuses).toEqual([204, 404]);
  });

  test.each(REFERENCES)(
    "refuses with 409 while %s references the asset, naming no records",
    async (_label, reference) => {
      const harness = await harnesses.start();
      const alice = await harness.seedUser();
      await uploadMedia(harness, alice, "media-used");
      await reference(harness, alice, "media-used");
      const { secret } = harness.mintToken(alice, ["media:delete"]);
      const etag = await etagOf(harness, secret, "media-used");

      const response = await harness.request("/media/media-used", {
        method: "DELETE",
        token: secret,
        headers: { "if-match": etag },
      });

      expect(response.status).toBe(409);
      expect(response.headers.get("content-type")).toBe("application/problem+json");
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({
        type: "urn:openstudy:problem:media_referenced",
        title: "Media Asset referenced",
        status: 409,
        code: "media_referenced",
        detail:
          "This Media Asset is still referenced by a Note (active or in the Trash) or a Note Type, so it was not deleted.",
      });
      expect(text).not.toContain("note-secret");
      expect(text).not.toContain(basicNoteType(harness, alice).noteType.id);
      expect((await harness.request("/media/media-used", { token: secret })).status).toBe(200);
      const content = await harness.request("/media/media-used/content", { token: secret });
      expect(new Uint8Array(await content.arrayBuffer())).toEqual(PNG_BYTES);
    },
  );
});
