import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DOMAIN_COMMAND_SCHEMA_VERSION } from "@openstudy/domain";
import {
  deleteMediaAsset,
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  getMediaAssetById,
  getNoteTypeById,
  listMediaAssets,
  MediaStorageError,
  migrateDatabase,
  type OpenStudyDatabase,
  openDatabase,
  resolveMediaAssetFilePath,
  resolveMediaTempDir,
  storeMediaAsset,
  user,
} from "./index";

const tempDirs: string[] = [];
const openDbs: OpenStudyDatabase[] = [];

function createTestDb(): OpenStudyDatabase {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-db-media-"));
  tempDirs.push(dir);
  const conn = openDatabase({ dataDir: dir });
  openDbs.push(conn);
  migrateDatabase(conn);
  return conn;
}

function seedUser(conn: OpenStudyDatabase, userId: string, email: string) {
  const now = new Date();
  conn.db
    .insert(user)
    .values({
      id: userId,
      name: userId,
      email,
      emailVerified: true,
      role: "user",
      disabledAt: null,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  return ensureUserCollectionSeeded(conn, userId);
}

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("@openstudy/db Media Asset storage, write-before-publish & delete protection", () => {
  test("writes bytes privately on the local volume before publishing SQLite metadata with NFC filename", async () => {
    const conn = createTestDb();
    const seeded = seedUser(conn, "usr-1", "usr1@example.com");
    const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const expectedSha = createHash("sha256").update(payload).digest("hex");

    const result = await storeMediaAsset(conn, {
      collectionId: seeded.collectionId,
      actorUserId: "usr-1",
      originalFilename: "folder/cafe\u0301-diagram.png",
      mimeType: "IMAGE/PNG; charset=binary",
      bytes: payload,
      maxBytes: 1024,
      isStaticTemplateAsset: true,
      operationId: "op-upload-1",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }

    expect(result.mediaAsset.collectionId).toBe(seeded.collectionId);
    expect(result.mediaAsset.originalFilename).toBe("caf\u00e9-diagram.png");
    expect(result.mediaAsset.mimeType).toBe("image/png");
    expect(result.mediaAsset.byteSize).toBe(payload.byteLength);
    expect(result.mediaAsset.sha256).toBe(expectedSha);
    expect(result.mediaAsset.isStaticTemplateAsset).toBe(true);

    const filePath = resolveMediaAssetFilePath(
      conn.paths.mediaDir,
      seeded.collectionId,
      result.mediaAsset.id,
    );
    expect(existsSync(filePath)).toBe(true);
    expect(new Uint8Array(readFileSync(filePath))).toEqual(payload);

    const fetched = getMediaAssetById(conn, seeded.collectionId, result.mediaAsset.id);
    expect(fetched).toEqual(result.mediaAsset);

    // Temp directory has no leftover part files
    const tmpDir = resolveMediaTempDir(conn.paths.mediaDir);
    if (existsSync(tmpDir)) {
      expect(readdirSync(tmpDir)).toEqual([]);
    }
  });

  test("leaves no published SQLite row and no final file when a write fails mid-stream", async () => {
    const conn = createTestDb();
    const seeded = seedUser(conn, "usr-fail", "fail@example.com");

    async function* failingStream(): AsyncGenerator<Uint8Array> {
      yield new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
      throw new Error("Simulated disk write interruption mid-stream");
    }

    await expect(
      storeMediaAsset(conn, {
        id: "asset-interrupted",
        collectionId: seeded.collectionId,
        actorUserId: "usr-fail",
        originalFilename: "broken.png",
        mimeType: "image/png",
        bytes: failingStream(),
        maxBytes: 1024,
        operationId: "op-interrupted",
      }),
    ).rejects.toThrow("Simulated disk write interruption mid-stream");

    expect(getMediaAssetById(conn, seeded.collectionId, "asset-interrupted")).toBeNull();
    expect(listMediaAssets(conn, seeded.collectionId)).toEqual([]);

    const finalPath = resolveMediaAssetFilePath(
      conn.paths.mediaDir,
      seeded.collectionId,
      "asset-interrupted",
    );
    expect(existsSync(finalPath)).toBe(false);

    const tmpDir = resolveMediaTempDir(conn.paths.mediaDir);
    if (existsSync(tmpDir)) {
      expect(readdirSync(tmpDir)).toEqual([]);
    }
  });

  test("enforces upload byte caps and MIME allowlist without publishing partial files or DB rows", async () => {
    const conn = createTestDb();
    const seeded = seedUser(conn, "usr-limits", "limits@example.com");

    await expect(
      storeMediaAsset(conn, {
        id: "asset-too-big",
        collectionId: seeded.collectionId,
        actorUserId: "usr-limits",
        originalFilename: "huge.png",
        mimeType: "image/png",
        bytes: new Uint8Array(2048),
        maxBytes: 512,
      }),
    ).rejects.toMatchObject({
      name: "MediaStorageError",
      code: "FILE_TOO_LARGE",
    });

    expect(getMediaAssetById(conn, seeded.collectionId, "asset-too-big")).toBeNull();
    expect(
      existsSync(
        resolveMediaAssetFilePath(conn.paths.mediaDir, seeded.collectionId, "asset-too-big"),
      ),
    ).toBe(false);

    await expect(
      storeMediaAsset(conn, {
        id: "asset-svg",
        collectionId: seeded.collectionId,
        actorUserId: "usr-limits",
        originalFilename: "xss.svg",
        mimeType: "image/svg+xml",
        bytes: new Uint8Array([60, 115, 118, 103, 62]),
        maxBytes: 1024,
      }),
    ).rejects.toBeInstanceOf(MediaStorageError);

    expect(getMediaAssetById(conn, seeded.collectionId, "asset-svg")).toBeNull();
  });

  test("command seam rejects media_asset.create if bytes were not written to local volume first", () => {
    const conn = createTestDb();
    const seeded = seedUser(conn, "usr-cmd", "cmd@example.com");

    const res = executeCollectionCommand(
      conn,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-direct-create",
        collectionId: seeded.collectionId,
        command: {
          type: "media_asset.create",
          payload: {
            id: "asset-ghost",
            originalFilename: "ghost.png",
            mimeType: "image/png",
            byteSize: 42,
            sha256: "b".repeat(64),
          },
        },
      },
      { actorUserId: "usr-cmd" },
    );

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("INVARIANT_VIOLATION");
    }
    expect(getMediaAssetById(conn, seeded.collectionId, "asset-ghost")).toBeNull();
  });

  test("refuses explicit deletion for any asset referenced by active Notes, trashed Notes, Note Type CSS/templates, or Image Occlusion payloads, and deletes cleanly once unreferenced", async () => {
    const conn = createTestDb();
    const seeded = seedUser(conn, "usr-del", "del@example.com");
    const otherSeeded = seedUser(conn, "usr-other", "other@example.com");

    const basicNoteTypeId = seeded.standardNoteTypeIds.basic;
    const basicNoteType = getNoteTypeById(conn, seeded.collectionId, basicNoteTypeId);
    const basicTemplateId = basicNoteType?.cardTemplates[0]?.id ?? "";
    expect(basicTemplateId.length).toBeGreaterThan(0);
    const upload = async (id: string, filename: string, mimeType = "image/png") => {
      const res = await storeMediaAsset(conn, {
        id,
        collectionId: seeded.collectionId,
        actorUserId: "usr-del",
        originalFilename: filename,
        mimeType,
        bytes: new Uint8Array([1, 2, 3, 4]),
        maxBytes: 1024,
      });
      expect(res.ok).toBe(true);
      return id;
    };

    const imgActiveId = await upload("asset-active-img", "active.png");
    const audTrashedId = await upload("asset-trashed-aud", "clip.mp3", "audio/mpeg");
    const cssFontId = await upload("asset-css-font", "font.woff2", "font/woff2");
    const tplObjId = await upload("asset-tpl-obj", "logo.png");
    const ioImgId = await upload("asset-io-img", "diagram.png");
    const unreferencedId = await upload("asset-free", "unused.png");

    // 1. Active Note referencing imgActiveId
    const createActiveNote = executeCollectionCommand(
      conn,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-note-active",
        collectionId: seeded.collectionId,
        command: {
          type: "note.create",
          payload: {
            id: "note-active",
            noteTypeId: basicNoteTypeId,
            fields: {
              Front: `<img src="openstudy-media://${imgActiveId}">`,
              Back: "Answer",
            },
            tags: [],
            cards: [
              {
                id: "card-active-1",
                generationKey: basicTemplateId,
                deckId: seeded.defaultDeckId,
              },
            ],
          },
        },
      },
      { actorUserId: "usr-del" },
    );
    expect(createActiveNote.ok).toBe(true);

    // 2. Trashed Note referencing audTrashedId
    const createTrashedNote = executeCollectionCommand(
      conn,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-note-trashed",
        collectionId: seeded.collectionId,
        command: {
          type: "note.create",
          payload: {
            id: "note-trashed",
            noteTypeId: basicNoteTypeId,
            fields: {
              Front: `Listen [sound:openstudy-media://${audTrashedId}]`,
              Back: "Audio",
            },
            tags: [],
            cards: [
              {
                id: "card-trashed-1",
                generationKey: basicTemplateId,
                deckId: seeded.defaultDeckId,
              },
            ],
          },
        },
      },
      { actorUserId: "usr-del" },
    );
    expect(createTrashedNote.ok).toBe(true);

    const trashNote = executeCollectionCommand(
      conn,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-trash-note",
        collectionId: seeded.collectionId,
        command: {
          type: "note.trash",
          payload: { id: "note-trashed" },
        },
      },
      { actorUserId: "usr-del" },
    );
    expect(trashNote.ok).toBe(true);

    // 3. Custom Note Type referencing cssFontId in CSS and tplObjId in template HTML
    const createCustomNt = executeCollectionCommand(
      conn,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-nt-custom",
        collectionId: seeded.collectionId,
        command: {
          type: "note_type.create",
          payload: {
            id: "nt-io-custom",
            name: "Custom IO",
            kind: "image_occlusion",
            css: `@font-face { font-family: Custom; src: url("openstudy-media://${cssFontId}"); }`,
            fields: [
              {
                id: "fld-io",
                name: "Occlusion",
                kind: "image_occlusion",
                ordinal: 0,
                sticky: false,
                rtl: false,
              },
            ],
            cardTemplates: [
              {
                id: "tpl-io-1",
                name: "IO Card",
                ordinal: 0,
                frontTemplate: `<object data="openstudy-media://${tplObjId}"></object>{{Occlusion}}`,
                backTemplate: "{{FrontSide}}",
                deckOverrideId: null,
              },
            ],
          },
        },
      },
      { actorUserId: "usr-del" },
    );
    expect(createCustomNt.ok).toBe(true);

    // 4. Image Occlusion Note referencing ioImgId in structured JSON
    const createIoNote = executeCollectionCommand(
      conn,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-note-io",
        collectionId: seeded.collectionId,
        command: {
          type: "note.create",
          payload: {
            id: "note-io",
            noteTypeId: "nt-io-custom",
            fields: {
              Occlusion: JSON.stringify({
                imageAssetId: ioImgId,
                naturalWidth: 100,
                naturalHeight: 100,
                revealMode: "hide-all-guess-one",
                shapes: [
                  {
                    id: "s1",
                    groupId: "g1",
                    kind: "rect",
                    x: 0.1,
                    y: 0.1,
                    width: 0.2,
                    height: 0.2,
                  },
                ],
              }),
            },
            tags: [],
            cards: [
              {
                id: "card-io-1",
                generationKey: "g1",
                deckId: seeded.defaultDeckId,
              },
            ],
          },
        },
      },
      { actorUserId: "usr-del" },
    );
    expect(createIoNote.ok).toBe(true);

    // All 5 referenced assets MUST refuse deletion
    for (const pinnedId of [imgActiveId, audTrashedId, cssFontId, tplObjId, ioImgId]) {
      const delRes = deleteMediaAsset(conn, {
        collectionId: seeded.collectionId,
        actorUserId: "usr-del",
        mediaAssetId: pinnedId,
      });
      expect(delRes.ok).toBe(false);
      if (!delRes.ok) {
        expect(delRes.code).toBe("INVARIANT_VIOLATION");
      }
      expect(getMediaAssetById(conn, seeded.collectionId, pinnedId)).not.toBeNull();
      expect(
        existsSync(resolveMediaAssetFilePath(conn.paths.mediaDir, seeded.collectionId, pinnedId)),
      ).toBe(true);
    }

    // Cross-Collection access & deletion is rejected
    expect(getMediaAssetById(conn, otherSeeded.collectionId, unreferencedId)).toBeNull();
    const crossDel = deleteMediaAsset(conn, {
      collectionId: otherSeeded.collectionId,
      actorUserId: "usr-other",
      mediaAssetId: unreferencedId,
    });
    expect(crossDel.ok).toBe(false);

    // Unreferenced asset deletes cleanly from both SQLite and local volume
    const freePath = resolveMediaAssetFilePath(
      conn.paths.mediaDir,
      seeded.collectionId,
      unreferencedId,
    );
    expect(existsSync(freePath)).toBe(true);

    const okDel = deleteMediaAsset(conn, {
      collectionId: seeded.collectionId,
      actorUserId: "usr-del",
      mediaAssetId: unreferencedId,
    });
    expect(okDel.ok).toBe(true);
    expect(getMediaAssetById(conn, seeded.collectionId, unreferencedId)).toBeNull();
    expect(existsSync(freePath)).toBe(false);
  });
});
