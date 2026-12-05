import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  getNoteTypeById,
  migrateDatabase,
  type OpenStudyDatabase,
  openDatabase,
  resolveMediaAssetFilePath,
  user,
} from "@openstudy/db";
import { DOMAIN_COMMAND_SCHEMA_VERSION } from "@openstudy/domain";
import { loadInstanceConfig } from "./config";
import {
  MEDIA_CAPABILITY_TTL_SECONDS,
  parseByteRangeHeader,
  signMediaCapabilityUrl,
  verifyMediaCapabilityRequest,
} from "./media-capability";
import {
  deleteCollectionMediaAsset,
  serveSignedMediaAsset,
  signCollectionMediaAssets,
  uploadCollectionMediaAsset,
} from "./media-service";
import { createTempDirTracker, createValidLocalEnv } from "./test-helpers";

const tempTracker = createTempDirTracker("openstudy-web-media-");
const openDbs: OpenStudyDatabase[] = [];

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()?.close();
  }
  tempTracker.cleanup();
});

function setupEnvAndDb(envOverrides?: Record<string, string>) {
  const baseDir = tempTracker.create();
  const env = createValidLocalEnv(baseDir, envOverrides);
  const config = loadInstanceConfig(env);
  const database = openDatabase({ dataDir: config.dataDir });
  openDbs.push(database);
  migrateDatabase(database);
  return { config, database };
}

function createSeededUser(database: OpenStudyDatabase, id: string, email: string) {
  const now = new Date();
  database.db
    .insert(user)
    .values({
      id,
      name: id,
      email,
      emailVerified: true,
      role: "user",
      disabledAt: null,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  return ensureUserCollectionSeeded(database, id);
}

describe("media-capability signing, verification & byte range parsing", () => {
  const signingKey = "test-signing-key-with-at-least-32-chars-abcdef";
  const origin = "https://study.example.com";
  const baseNow = Date.UTC(2026, 6, 1, 12, 0, 0);

  test("mints 15-minute HMAC-SHA256 capability URLs and rejects tampered or expired requests", () => {
    const signed = signMediaCapabilityUrl({
      origin,
      signingKey,
      userId: "user-1",
      mediaAssetId: "asset-abc",
      now: baseNow,
    });

    expect(signed.expiresAt).toBe(baseNow + MEDIA_CAPABILITY_TTL_SECONDS * 1000);
    expect(signed.url.startsWith(`${origin}/api/media/asset-abc?`)).toBe(true);

    const valid = verifyMediaCapabilityRequest({
      signingKey,
      mediaAssetId: "asset-abc",
      url: new URL(signed.url),
      now: baseNow + 60_000,
    });
    expect(valid).toEqual({
      ok: true,
      userId: "user-1",
      mediaAssetId: "asset-abc",
      exp: Math.floor(baseNow / 1000) + MEDIA_CAPABILITY_TTL_SECONDS,
    });

    // Expired exactly at exp boundary
    const expired = verifyMediaCapabilityRequest({
      signingKey,
      mediaAssetId: "asset-abc",
      url: new URL(signed.url),
      now: signed.expiresAt,
    });
    expect(expired).toEqual({ ok: false, reason: "expired" });

    // Tampered mediaAssetId path
    const wrongAsset = verifyMediaCapabilityRequest({
      signingKey,
      mediaAssetId: "asset-other",
      url: new URL(signed.url),
      now: baseNow + 1_000,
    });
    expect(wrongAsset).toEqual({ ok: false, reason: "invalid_signature" });

    // Tampered userId query param
    const tamperedUserUrl = new URL(signed.url);
    tamperedUserUrl.searchParams.set("u", "user-2");
    expect(
      verifyMediaCapabilityRequest({
        signingKey,
        mediaAssetId: "asset-abc",
        url: tamperedUserUrl,
        now: baseNow + 1_000,
      }),
    ).toEqual({ ok: false, reason: "invalid_signature" });

    // Tampered exp query param
    const tamperedExpUrl = new URL(signed.url);
    tamperedExpUrl.searchParams.set("exp", String(Math.floor(baseNow / 1000) + 99_999));
    expect(
      verifyMediaCapabilityRequest({
        signingKey,
        mediaAssetId: "asset-abc",
        url: tamperedExpUrl,
        now: baseNow + 1_000,
      }),
    ).toEqual({ ok: false, reason: "invalid_signature" });

    // Wrong signing key
    expect(
      verifyMediaCapabilityRequest({
        signingKey: "different-signing-key-with-at-least-32-chars-xyz",
        mediaAssetId: "asset-abc",
        url: new URL(signed.url),
        now: baseNow + 1_000,
      }),
    ).toEqual({ ok: false, reason: "invalid_signature" });
  });

  test("parses valid single byte ranges and rejects unsatisfiable or malformed ranges", () => {
    expect(parseByteRangeHeader("bytes=0-3", 10)).toEqual({ ok: true, start: 0, end: 3 });
    expect(parseByteRangeHeader("bytes=4-", 10)).toEqual({ ok: true, start: 4, end: 9 });
    expect(parseByteRangeHeader("bytes=-3", 10)).toEqual({ ok: true, start: 7, end: 9 });
    expect(parseByteRangeHeader("bytes=5-999", 10)).toEqual({ ok: true, start: 5, end: 9 });
    expect(parseByteRangeHeader("bytes=-999", 10)).toEqual({ ok: true, start: 0, end: 9 });

    expect(parseByteRangeHeader("bytes=10-12", 10)).toEqual({ ok: false });
    expect(parseByteRangeHeader("bytes=5-2", 10)).toEqual({ ok: false });
    expect(parseByteRangeHeader("bytes=-0", 10)).toEqual({ ok: false });
    expect(parseByteRangeHeader("bytes=0-1, 2-3", 10)).toEqual({ ok: false });
    expect(parseByteRangeHeader("items=0-5", 10)).toEqual({ ok: false });
  });
});

describe("media-service upload, capability delivery, Range support, revocation & delete protection", () => {
  test("uploads Media Asset, serves full + Range responses with required headers, and revokes immediately when User is disabled", async () => {
    const { config, database } = setupEnvAndDb({ OPENSTUDY_MAX_UPLOAD_BYTES: "2048" });
    const seedA = createSeededUser(database, "user-a", "a@example.com");
    createSeededUser(database, "user-b", "b@example.com");

    const bytes = new TextEncoder().encode("0123456789ABCDEF");
    const baseNow = Date.UTC(2026, 6, 1, 14, 0, 0);

    const uploaded = await uploadCollectionMediaAsset(database, config, "user-a", {
      originalFilename: "sample.png",
      mimeType: "image/png",
      bytes,
      now: baseNow,
    });
    expect(uploaded.ok).toBe(true);
    if (!uploaded.ok) {
      return;
    }

    const assetId = uploaded.data.mediaAsset.id;
    expect(uploaded.data.uri).toBe(`openstudy-media://${assetId}`);
    expect(uploaded.data.mediaAsset.byteSize).toBe(16);

    // 1. Valid GET request streams bytes with required CORS/CORP/cache/security headers
    const fullRes = await serveSignedMediaAsset(
      database,
      config,
      assetId,
      new Request(uploaded.data.url, { method: "GET" }),
      baseNow + 5_000,
    );
    expect(fullRes.status).toBe(200);
    expect(fullRes.headers.get("content-type")).toBe("image/png");
    expect(fullRes.headers.get("cache-control")).toBe("private, max-age=300");
    expect(fullRes.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    expect(fullRes.headers.get("access-control-allow-origin")).toBe("*");
    expect(fullRes.headers.get("accept-ranges")).toBe("bytes");
    expect(fullRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(fullRes.headers.get("content-length")).toBe("16");
    expect(await fullRes.text()).toBe("0123456789ABCDEF");

    // 2. HEAD request returns headers with empty body
    const headRes = await serveSignedMediaAsset(
      database,
      config,
      assetId,
      new Request(uploaded.data.url, { method: "HEAD" }),
      baseNow + 5_000,
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("content-length")).toBe("16");
    expect(await headRes.text()).toBe("");

    // 3. HTTP Range request returns 206 Partial Content
    const rangeRes = await serveSignedMediaAsset(
      database,
      config,
      assetId,
      new Request(uploaded.data.url, {
        method: "GET",
        headers: { Range: "bytes=4-9" },
      }),
      baseNow + 5_000,
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("content-range")).toBe("bytes 4-9/16");
    expect(rangeRes.headers.get("content-length")).toBe("6");
    expect(rangeRes.headers.get("access-control-allow-origin")).toBe("*");
    expect(rangeRes.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    expect(await rangeRes.text()).toBe("456789");

    // 4. Unsatisfiable Range returns 416
    const badRangeRes = await serveSignedMediaAsset(
      database,
      config,
      assetId,
      new Request(uploaded.data.url, {
        method: "GET",
        headers: { Range: "bytes=100-200" },
      }),
      baseNow + 5_000,
    );
    expect(badRangeRes.status).toBe(416);
    expect(badRangeRes.headers.get("content-range")).toBe("bytes */16");

    // 5. Cross-Collection signed capability (forged for User B) is rejected immediately
    const crossCap = signMediaCapabilityUrl({
      origin: config.origin,
      signingKey: config.secrets.getAppSigningKey(),
      userId: "user-b",
      mediaAssetId: assetId,
      now: baseNow,
    });
    const crossRes = await serveSignedMediaAsset(
      database,
      config,
      assetId,
      new Request(crossCap.url, { method: "GET" }),
      baseNow + 5_000,
    );
    expect(crossRes.status).toBe(403);

    // 6. Batch signing for User A includes signed URLs + authoritative mimeTypes; User B gets empty maps
    const signForA = signCollectionMediaAssets(database, config, "user-a", [assetId], baseNow);
    expect(signForA.ok).toBe(true);
    if (signForA.ok) {
      expect(signForA.data.urls[assetId]).toContain(`/api/media/${assetId}?`);
      expect(signForA.data.mimeTypes[assetId]).toBe("image/png");
    }

    const signForB = signCollectionMediaAssets(database, config, "user-b", [assetId], baseNow);
    expect(signForB.ok).toBe(true);
    if (signForB.ok) {
      expect(signForB.data.urls).toEqual({});
      expect(signForB.data.mimeTypes).toEqual({});
    }

    // 7. Live active-User revocation: disabling User A immediately rejects the STILL-UNEXPIRED URL!
    database.sqlite
      .query("UPDATE user SET disabled_at = ? WHERE id = ?")
      .run(baseNow + 10_000, "user-a");

    const revokedRes = await serveSignedMediaAsset(
      database,
      config,
      assetId,
      new Request(uploaded.data.url, { method: "GET" }),
      baseNow + 11_000,
    );
    expect(revokedRes.status).toBe(403);
    expect(revokedRes.headers.get("cache-control")).toBe("no-store");

    // Re-enable User A, attach asset to a Note, verify delete is refused, then upload & delete an unused asset
    database.sqlite.query("UPDATE user SET disabled_at = NULL WHERE id = ?").run("user-a");
    const basicNt = getNoteTypeById(database, seedA.collectionId, seedA.standardNoteTypeIds.basic);
    const tplId = basicNt?.cardTemplates[0]?.id ?? "";

    const noteCmd = executeCollectionCommand(
      database,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-ref-note",
        collectionId: seedA.collectionId,
        command: {
          type: "note.create",
          payload: {
            id: "note-ref-1",
            noteTypeId: seedA.standardNoteTypeIds.basic,
            fields: { Front: `<img src="openstudy-media://${assetId}">`, Back: "Back" },
            tags: [],
            cards: [{ id: "card-ref-1", generationKey: tplId, deckId: seedA.defaultDeckId }],
          },
        },
      },
      { actorUserId: "user-a" },
    );
    expect(noteCmd.ok).toBe(true);

    const refusedDelete = deleteCollectionMediaAsset(database, "user-a", { mediaAssetId: assetId });
    expect(refusedDelete.ok).toBe(false);
    if (!refusedDelete.ok) {
      expect(refusedDelete.status).toBe(422);
    }

    // Oversized upload rejected with 413
    const oversized = await uploadCollectionMediaAsset(database, config, "user-a", {
      originalFilename: "huge.png",
      mimeType: "image/png",
      bytes: new Uint8Array(4096),
    });
    expect(oversized.ok).toBe(false);
    if (!oversized.ok) {
      expect(oversized.status).toBe(413);
    }

    // Unsupported MIME rejected with 415
    const badMime = await uploadCollectionMediaAsset(database, config, "user-a", {
      originalFilename: "evil.html",
      mimeType: "text/html",
      bytes: new Uint8Array([60, 104, 116, 109, 108, 62]),
    });
    expect(badMime.ok).toBe(false);
    if (!badMime.ok) {
      expect(badMime.status).toBe(415);
    }

    // Unreferenced upload deletes cleanly
    const unusedUpload = await uploadCollectionMediaAsset(database, config, "user-a", {
      originalFilename: "temp.png",
      mimeType: "image/png",
      bytes: new Uint8Array([1, 2, 3]),
    });
    expect(unusedUpload.ok).toBe(true);
    if (!unusedUpload.ok) return;

    const unusedId = unusedUpload.data.mediaAsset.id;
    const diskPath = resolveMediaAssetFilePath(
      database.paths.mediaDir,
      seedA.collectionId,
      unusedId,
    );
    expect(existsSync(diskPath)).toBe(true);

    const deleted = deleteCollectionMediaAsset(database, "user-a", { mediaAssetId: unusedId });
    expect(deleted.ok).toBe(true);
    expect(existsSync(diskPath)).toBe(false);
  });
});
