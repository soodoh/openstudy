import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { rmSync } from "node:fs";
import { createPublicApiHarnessTracker, type PublicApiHarness } from "./test-harness";

const harnesses = createPublicApiHarnessTracker("openstudy-public-api-media-");

afterEach(() => {
  setSystemTime();
  harnesses.cleanup();
});

const CREATED_AT = "2026-03-04T05:06:07.000Z";
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0x7f,
]);
// sha256 of PNG_BYTES, computed independently with `shasum -a 256`.
const PNG_SHA256 = "b944018ef9802bada2fa5b24099d8d1bb28ac56621cae5e0634532fbbb6a791a";

async function uploadMedia(
  harness: PublicApiHarness,
  userId: string,
  input: { id: string; originalFilename?: string; mimeType?: string; bytes?: Uint8Array },
): Promise<void> {
  const result = await harness.runtime.uploadMediaAsset(
    { userId, sessionId: "test-session" },
    {
      id: input.id,
      originalFilename: input.originalFilename ?? "diagram.png",
      mimeType: input.mimeType ?? "image/png",
      bytes: input.bytes ?? PNG_BYTES,
    },
  );
  if (!result.ok) throw new Error(result.error);
}

describe("GET /api/v1/media/{id}", () => {
  test("returns the Media Asset metadata with a strong ETag for a PAT with media:read", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    setSystemTime(new Date(CREATED_AT));
    await uploadMedia(harness, alice, { id: "media-diagram" });
    setSystemTime();
    const { secret } = harness.mintToken(alice, ["media:read"]);

    const response = await harness.request("/media/media-diagram", { token: secret });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("etag")).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
    expect(await response.json()).toEqual({
      id: "media-diagram",
      originalFilename: "diagram.png",
      mimeType: "image/png",
      byteSize: 11,
      sha256: PNG_SHA256,
      createdAt: CREATED_AT,
    });
  });

  test("the ETag is stable across reads and differs between Media Assets", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    await uploadMedia(harness, alice, { id: "media-one" });
    await uploadMedia(harness, alice, { id: "media-two" });
    const { secret } = harness.mintToken(alice, ["media:read"]);
    const etagOf = async (id: string) =>
      (await harness.request(`/media/${id}`, { token: secret })).headers.get("etag");

    const first = await etagOf("media-one");

    expect(await etagOf("media-one")).toBe(first);
    expect(await etagOf("media-two")).not.toBe(first);
  });

  test.each([["media:write"], ["media:delete"]] as const)(
    "%s also grants reading Media Asset metadata",
    async (scope) => {
      const harness = await harnesses.start();
      const alice = await harness.seedUser();
      await uploadMedia(harness, alice, { id: "media-diagram" });
      const { secret } = harness.mintToken(alice, [scope]);

      const response = await harness.request("/media/media-diagram", { token: secret });

      expect(response.status).toBe(200);
    },
  );
});

interface MediaPage {
  readonly items: readonly { readonly id: string; readonly [key: string]: unknown }[];
  readonly nextCursor: string | null;
}

describe("GET /api/v1/media", () => {
  test("pages through only this Collection's Media Assets oldest first, ties broken by ID", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const bob = await harness.seedUser();
    setSystemTime(new Date("2030-01-01T00:00:00.000Z"));
    await uploadMedia(harness, alice, { id: "media-late" });
    setSystemTime(new Date(CREATED_AT));
    // Created out of ID order, all at the same instant: the ID breaks the tie.
    for (const id of ["media-c", "media-a", "media-b"]) await uploadMedia(harness, alice, { id });
    await uploadMedia(harness, bob, { id: "media-bob" });
    setSystemTime();
    const { secret } = harness.mintToken(alice, ["media:read"]);

    const pages: MediaPage[] = [];
    let cursor: string | null = null;
    do {
      const query: string = `?limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const response = await harness.request(`/media${query}`, { token: secret });
      expect(response.status).toBe(200);
      expect(response.headers.get("etag")).toBeNull();
      const page = (await response.json()) as MediaPage;
      pages.push(page);
      cursor = page.nextCursor;
    } while (cursor);

    expect(pages.map((page) => page.items.map((item) => item.id))).toEqual([
      ["media-a", "media-b", "media-c"],
      ["media-late"],
    ]);
    expect(pages[0]?.items[0]).toEqual({
      id: "media-a",
      originalFilename: "diagram.png",
      mimeType: "image/png",
      byteSize: 11,
      sha256: PNG_SHA256,
      createdAt: CREATED_AT,
    });
  });

  test("rejects unknown query parameters and a cursor from another list with 422", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    for (const id of ["media-a", "media-b"]) await uploadMedia(harness, alice, { id });
    harness.runtime.createDeck(alice, { id: "deck-a", name: "A" });
    harness.runtime.createDeck(alice, { id: "deck-b", name: "B" });
    const { secret } = harness.mintToken(alice, ["media:read", "decks:read"]);
    const deckPage = (await (
      await harness.request("/decks?limit=1", { token: secret })
    ).json()) as MediaPage;

    const unknown = await harness.request("/media?mimeType=image%2Fpng", { token: secret });
    const foreignCursor = await harness.request(
      `/media?cursor=${encodeURIComponent(deckPage.nextCursor ?? "")}`,
      { token: secret },
    );

    expect(unknown.status).toBe(422);
    expect(await unknown.json()).toMatchObject({
      code: "validation_failed",
      errors: [{ parameter: "mimeType" }],
    });
    expect(foreignCursor.status).toBe(422);
    expect(await foreignCursor.json()).toMatchObject({
      code: "validation_failed",
      errors: [{ parameter: "cursor" }],
    });
  });

  test("a PAT without a media scope gets 403", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["notes:read"]);

    const response = await harness.request("/media", { token: secret });

    expect(response.status).toBe(403);
  });
});

describe("GET /api/v1/media/{id}/content", () => {
  test("streams the exact bytes with the stored MIME type and safe download headers", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    await uploadMedia(harness, alice, { id: "media-diagram" });
    const { secret } = harness.mintToken(alice, ["media:read"]);

    const response = await harness.request("/media/media-diagram/content", { token: secret });

    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toEqual({
      "content-type": "image/png",
      "content-length": "11",
      "content-disposition": `attachment; filename="diagram.png"; filename*=UTF-8''diagram.png`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    });
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG_BYTES);
  });

  test.each([
    [
      "細胞 (1)*.png",
      `attachment; filename="__ (1)*.png"; filename*=UTF-8''%E7%B4%B0%E8%83%9E%20%281%29%2A.png`,
    ],
    [
      'cell "a";b.png',
      `attachment; filename="cell _a_;b.png"; filename*=UTF-8''cell%20%22a%22%3Bb.png`,
    ],
  ])("encodes the filename %p safely in Content-Disposition", async (filename, expected) => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    await uploadMedia(harness, alice, { id: "media-named", originalFilename: filename });
    const { secret } = harness.mintToken(alice, ["media:read"]);

    const response = await harness.request("/media/media-named/content", { token: secret });

    expect(response.headers.get("content-disposition")).toBe(expected);
  });

  test("stored bytes that vanished while the row remains are a 500, not a 404", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    await uploadMedia(harness, alice, { id: "media-diagram" });
    // Simulate a damaged volume: remove the bytes behind the API's back.
    for (const path of new Bun.Glob("media/*/media-diagram").scanSync({
      cwd: harness.dataDir,
      absolute: true,
    })) {
      rmSync(path);
    }
    const { secret } = harness.mintToken(alice, ["media:read"]);

    const response = await harness.request("/media/media-diagram/content", { token: secret });

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ code: "internal_error" });
  });

  test("audio bytes keep their stored MIME type", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const bytes = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00]);
    await uploadMedia(harness, alice, {
      id: "media-audio",
      originalFilename: "word.mp3",
      mimeType: "audio/mp3",
      bytes,
    });
    const { secret } = harness.mintToken(alice, ["media:delete"]);

    const response = await harness.request("/media/media-audio/content", { token: secret });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("audio/mpeg");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  });
});

test("no Media Asset response carries a storage path or a signed capability URL", async () => {
  const harness = await harnesses.start();
  const alice = await harness.seedUser();
  await uploadMedia(harness, alice, { id: "media-diagram" });
  const { secret } = harness.mintToken(alice, ["media:read"]);

  const texts: string[] = [];
  for (const path of ["/media", "/media/media-diagram", "/media/media-diagram/content"]) {
    const response = await harness.request(path, { token: secret });
    expect(response.status).toBe(200);
    texts.push(JSON.stringify(Object.fromEntries(response.headers)));
    if (path !== "/media/media-diagram/content") texts.push(await response.text());
  }

  for (const text of texts) {
    expect(text).not.toContain(harness.dataDir);
    expect(text).not.toContain("/api/media/");
    expect(text).not.toMatch(/https?:|"url"|"uri"|openstudy-media:|sig=|exp=/);
  }
});

const NOT_FOUND_BODY = {
  type: "urn:openstudy:problem:not_found",
  title: "Not found",
  status: 404,
  detail: "The requested resource does not exist in this Collection.",
  code: "not_found",
};

describe.each([["/media/{id}"], ["/media/{id}/content"]])("GET /api/v1%s", (template) => {
  test("a missing, malformed, or other User's Media Asset returns one identical 404", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const bob = await harness.seedUser();
    await uploadMedia(harness, alice, { id: "media-alice" });
    await uploadMedia(harness, bob, { id: "media-bob" });
    const { secret } = harness.mintToken(alice, ["media:read"]);
    const ids = ["media-missing", "media-bob", "%2E%2E", "a%2Fb", "x".repeat(200)];

    const snapshots = await Promise.all(
      ids.map(async (id) => {
        const response = await harness.request(template.replace("{id}", id), { token: secret });
        return {
          status: response.status,
          contentType: response.headers.get("content-type"),
          etag: response.headers.get("etag"),
          body: await response.json(),
        };
      }),
    );

    for (const snapshot of snapshots) {
      expect(snapshot).toEqual({
        status: 404,
        contentType: "application/problem+json",
        etag: null,
        body: NOT_FOUND_BODY,
      });
    }
  });

  test("a PAT without a media scope gets 403 before the lookup", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    await uploadMedia(harness, alice, { id: "media-alice" });
    const { secret } = harness.mintToken(alice, ["decks:read", "notes:read"]);

    const response = await harness.request(template.replace("{id}", "media-alice"), {
      token: secret,
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: "insufficient_scope",
      requiredScopes: ["media:read"],
    });
  });
});
