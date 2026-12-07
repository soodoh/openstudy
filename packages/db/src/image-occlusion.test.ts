import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestPngBytes } from "@openstudy/config/test-media-fixtures";
import {
  DOMAIN_COMMAND_SCHEMA_VERSION,
  type ImageOcclusionPayload,
  serializeImageOcclusionPayload,
} from "@openstudy/domain";
import { and, eq } from "drizzle-orm";
import {
  cards,
  deleteMediaAsset,
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  isMediaAssetReferencedInCollection,
  mediaAssets,
  migrateDatabase,
  openDatabase,
  runScheduledUnusedMediaCleanup,
  storeMediaAsset,
  user,
} from "./index";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-db-io-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function insertUser(conn: ReturnType<typeof openDatabase>, id: string, email: string): void {
  const now = new Date();
  conn.db
    .insert(user)
    .values({
      id,
      name: email,
      email,
      emailVerified: false,
      role: "user",
      disabledAt: null,
      createdAt: now,
      updatedAt: now,
    })
    .run();
}

function buildPayload(overrides?: Partial<ImageOcclusionPayload>): ImageOcclusionPayload {
  return {
    imageAssetId: "img-io-1",
    naturalWidth: 800,
    naturalHeight: 600,
    revealMode: "hide-all-guess-one",
    shapes: [
      { id: "s1", groupId: "g1", kind: "rect", x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
      { id: "s2", groupId: "g1", kind: "ellipse", cx: 0.5, cy: 0.5, rx: 0.1, ry: 0.1 },
      {
        id: "s3",
        groupId: "g2",
        kind: "polygon",
        points: [
          { x: 0.7, y: 0.7 },
          { x: 0.9, y: 0.7 },
          { x: 0.8, y: 0.9 },
        ],
      },
    ],
    ...overrides,
  };
}

describe("@openstudy/db Image Occlusion command seam, orphans & media pinning", () => {
  test("creates 1 Card per Occlusion Group, rejects malformed payloads & zero shapes, and preserves FSRS Scheduling State across image replacement and orphan reactivation", () => {
    const dataDir = createTempDir();
    const conn = openDatabase({ dataDir });
    try {
      migrateDatabase(conn);
      insertUser(conn, "usr-io", "io@example.com");
      const seed = ensureUserCollectionSeeded(conn, "usr-io");
      expect(seed.imageOcclusionNoteTypeId).toBeTruthy();
      // note.create and note.update only accept references to Media Assets stored in the
      // Collection.
      conn.db
        .insert(mediaAssets)
        .values(
          ["img-io-1", "img-io-2"].map((id) => ({
            id,
            collectionId: seed.collectionId,
            originalFilename: "diagram.png",
            mimeType: "image/png",
            byteSize: 1,
            sha256: id,
            createdAt: 0,
          })),
        )
        .run();

      // 1. Reject malformed coordinates outside 0..1
      const badCoords = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-bad-coords",
        collectionId: seed.collectionId,
        command: {
          type: "note.create",
          payload: {
            id: "note-bad-1",
            noteTypeId: seed.imageOcclusionNoteTypeId,
            fields: {
              Occlusion: JSON.stringify({
                imageAssetId: "img-io-1",
                naturalWidth: 800,
                naturalHeight: 600,
                revealMode: "hide-all-guess-one",
                shapes: [
                  {
                    id: "s1",
                    groupId: "g1",
                    kind: "rect",
                    x: 0.9,
                    y: 0.1,
                    width: 0.3,
                    height: 0.2,
                  },
                ],
              }),
            },
            tags: [],
            cards: [{ id: "card-bad-1", generationKey: "g1", deckId: seed.defaultDeckId }],
          },
        },
      });
      expect(badCoords.ok).toBe(false);
      if (!badCoords.ok) {
        expect(badCoords.code).toBe("INVARIANT_VIOLATION");
      }

      // 2. Reject zero shapes on new Note creation
      const zeroShapes = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-zero-shapes",
        collectionId: seed.collectionId,
        command: {
          type: "note.create",
          payload: {
            id: "note-zero-1",
            noteTypeId: seed.imageOcclusionNoteTypeId,
            fields: {
              Occlusion: serializeImageOcclusionPayload(buildPayload({ shapes: [] })),
            },
            tags: [],
            cards: [{ id: "card-zero-1", generationKey: "g1", deckId: seed.defaultDeckId }],
          },
        },
      });
      expect(zeroShapes.ok).toBe(false);

      // 3. Valid Note with 3 shapes across 2 Occlusion Groups -> 2 Cards (g1, g2)
      const created = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-create-io",
        collectionId: seed.collectionId,
        command: {
          type: "note.create",
          payload: {
            id: "note-io-1",
            noteTypeId: seed.imageOcclusionNoteTypeId,
            fields: {
              Occlusion: serializeImageOcclusionPayload(buildPayload()),
              Header: "Anatomy Diagram",
            },
            tags: ["anatomy"],
            cards: [
              { id: "card-g1", generationKey: "g1", deckId: seed.defaultDeckId },
              { id: "card-g2", generationKey: "g2", deckId: seed.defaultDeckId },
            ],
          },
        },
      });
      expect(created.ok).toBe(true);

      // Give card-g2 non-trivial FSRS Scheduling State so we can verify preservation
      conn.db
        .update(cards)
        .set({
          state: "review",
          reps: 7,
          lapses: 1,
          stability: 18.5,
          difficulty: 4.2,
          scheduledDays: 14,
          dueDay: "2026-06-01",
        })
        .where(and(eq(cards.collectionId, seed.collectionId), eq(cards.id, "card-g2")))
        .run();

      // 4. Replacing base image preserves both groupIds and exact Scheduling State
      const replacedImg = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-replace-img",
        collectionId: seed.collectionId,
        command: {
          type: "note.update",
          payload: {
            id: "note-io-1",
            fields: {
              Occlusion: serializeImageOcclusionPayload(buildPayload({ imageAssetId: "img-io-2" })),
              Header: "Anatomy Diagram",
            },
          },
        },
      });
      expect(replacedImg.ok).toBe(true);

      const cardG2AfterReplace = conn.db.select().from(cards).where(eq(cards.id, "card-g2")).get();
      expect(cardG2AfterReplace?.trashedAt).toBeNull();
      expect(cardG2AfterReplace?.reps).toBe(7);
      expect(cardG2AfterReplace?.stability).toBe(18.5);
      expect(cardG2AfterReplace?.difficulty).toBe(4.2);

      // 5. Ungrouping s2 into g3 creates a 3rd Card while preserving g1 & g2
      const [s0, s1, s2] = buildPayload({ imageAssetId: "img-io-2" }).shapes;
      if (!s0 || !s1 || !s2) throw new Error("Expected 3 shapes");
      const ungroupedPayload = buildPayload({
        imageAssetId: "img-io-2",
        shapes: [s0, { ...s1, groupId: "g3" }, s2],
      });
      const ungrouped = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-ungroup",
        collectionId: seed.collectionId,
        command: {
          type: "note.update",
          payload: {
            id: "note-io-1",
            fields: {
              Occlusion: serializeImageOcclusionPayload(ungroupedPayload),
              Header: "Anatomy Diagram",
            },
          },
        },
      });
      expect(ungrouped.ok).toBe(true);
      const activeAfterUngroup = conn.db
        .select()
        .from(cards)
        .where(eq(cards.noteId, "note-io-1"))
        .all()
        .filter((c) => c.trashedAt === null);
      expect(activeAfterUngroup.map((c) => c.generationKey).sort()).toEqual(["g1", "g2", "g3"]);

      // 6. Deleting Occlusion Group g2 without confirmOrphanCards -> ORPHAN_CONFIRMATION_REQUIRED
      const withoutG2Payload = buildPayload({
        imageAssetId: "img-io-2",
        shapes: [s0, { ...s1, groupId: "g3" }],
      });
      const unconfirmed = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-orphan-unconfirmed",
        collectionId: seed.collectionId,
        command: {
          type: "note.update",
          payload: {
            id: "note-io-1",
            fields: {
              Occlusion: serializeImageOcclusionPayload(withoutG2Payload),
              Header: "Anatomy Diagram",
            },
          },
        },
      });
      expect(unconfirmed.ok).toBe(false);
      if (!unconfirmed.ok) {
        expect(unconfirmed.code).toBe("ORPHAN_CONFIRMATION_REQUIRED");
        expect(unconfirmed.impact?.affectedCount).toBe(1);
        expect(unconfirmed.impact?.affectedCards[0]?.generationKey).toBe("g2");
      }

      // 7. Confirmed save moves g2 to Trash with trashReason = "orphan"
      const confirmed = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-orphan-confirmed",
        collectionId: seed.collectionId,
        command: {
          type: "note.update",
          payload: {
            id: "note-io-1",
            fields: {
              Occlusion: serializeImageOcclusionPayload(withoutG2Payload),
              Header: "Anatomy Diagram",
            },
            confirmOrphanCards: true,
          },
        },
      });
      expect(confirmed.ok).toBe(true);

      const orphanedG2 = conn.db.select().from(cards).where(eq(cards.id, "card-g2")).get();
      expect(orphanedG2?.trashedAt).not.toBeNull();
      expect(orphanedG2?.trashReason).toBe("orphan");

      // 8. Restoring g2 before permanent purge reactivates card-g2 with FSRS Scheduling State intact
      const restored = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-restore-g2",
        collectionId: seed.collectionId,
        command: {
          type: "note.update",
          payload: {
            id: "note-io-1",
            fields: {
              Occlusion: serializeImageOcclusionPayload(ungroupedPayload),
              Header: "Anatomy Diagram",
            },
          },
        },
      });
      expect(restored.ok).toBe(true);

      const reactivatedG2 = conn.db.select().from(cards).where(eq(cards.id, "card-g2")).get();
      expect(reactivatedG2?.trashedAt).toBeNull();
      expect(reactivatedG2?.trashReason).toBeNull();
      expect(reactivatedG2?.reps).toBe(7);
      expect(reactivatedG2?.stability).toBe(18.5);
      expect(reactivatedG2?.difficulty).toBe(4.2);
    } finally {
      conn.close();
    }
  });

  test("active and trashed Image Occlusion Notes pin their base imageAssetId against explicit delete and unused-media GC", async () => {
    const dataDir = createTempDir();
    const conn = openDatabase({ dataDir });
    const t0 = 1_700_000_000_000;
    const tAfterGrace = t0 + 48 * 3_600_000;
    try {
      migrateDatabase(conn);
      insertUser(conn, "usr-gc", "gc@example.com");
      const seed = ensureUserCollectionSeeded(conn, "usr-gc", { now: t0 });

      const pngBytes = createTestPngBytes(16, 16);
      const storedBase = await storeMediaAsset(conn, {
        id: "io-pinned-base",
        collectionId: seed.collectionId,
        originalFilename: "diagram.png",
        mimeType: "image/png",
        bytes: pngBytes,
        maxBytes: 1_000_000,
        now: t0,
      });
      expect(storedBase.ok).toBe(true);
      if (storedBase.ok) {
        expect(storedBase.mediaAsset.id).toBe("io-pinned-base");
      }

      const storedOrphan = await storeMediaAsset(conn, {
        id: "io-unused-img",
        collectionId: seed.collectionId,
        originalFilename: "unused.png",
        mimeType: "image/png",
        bytes: pngBytes,
        maxBytes: 1_000_000,
        now: t0,
      });
      expect(storedOrphan.ok).toBe(true);
      if (storedOrphan.ok) {
        expect(storedOrphan.mediaAsset.id).toBe("io-unused-img");
      }

      const created = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-create-pinned-io",
          collectionId: seed.collectionId,
          command: {
            type: "note.create",
            payload: {
              id: "note-pinned-io",
              noteTypeId: seed.imageOcclusionNoteTypeId,
              fields: {
                Occlusion: serializeImageOcclusionPayload(
                  buildPayload({ imageAssetId: "io-pinned-base" }),
                ),
              },
              tags: [],
              cards: [
                { id: "c-pin-1", generationKey: "g1", deckId: seed.defaultDeckId },
                { id: "c-pin-2", generationKey: "g2", deckId: seed.defaultDeckId },
              ],
            },
          },
        },
        { now: t0 },
      );
      expect(created.ok).toBe(true);

      // Active IO Note pins io-pinned-base
      expect(isMediaAssetReferencedInCollection(conn, seed.collectionId, "io-pinned-base")).toBe(
        true,
      );
      const delActive = deleteMediaAsset(conn, {
        collectionId: seed.collectionId,
        mediaAssetId: "io-pinned-base",
      });
      expect(delActive.ok).toBe(false);

      // Trash the IO Note -> STILL pinned against both explicit delete and scheduled GC
      const trashed = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-trash-pinned-io",
          collectionId: seed.collectionId,
          command: {
            type: "note.trash",
            payload: { id: "note-pinned-io" },
          },
        },
        { now: t0 + 1000 },
      );
      expect(trashed.ok).toBe(true);

      expect(isMediaAssetReferencedInCollection(conn, seed.collectionId, "io-pinned-base")).toBe(
        true,
      );
      const gcSummary = runScheduledUnusedMediaCleanup(conn, {
        now: tAfterGrace,
        collectionId: seed.collectionId,
        force: true,
      });
      expect(gcSummary.deletedAssetIds).toEqual(["io-unused-img"]);
      expect(gcSummary.deletedAssetIds).not.toContain("io-pinned-base");
    } finally {
      conn.close();
    }
  });
});
