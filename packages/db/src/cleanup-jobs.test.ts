import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestPngBytes } from "@openstudy/config/test-media-fixtures";
import { createInitialSchedulingState, DOMAIN_COMMAND_SCHEMA_VERSION } from "@openstudy/domain";
import { eq } from "drizzle-orm";
import {
  attempts,
  cards,
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  getCollectionOverview,
  getMediaAssetById,
  migrateDatabase,
  notes,
  openDatabase,
  resolveMediaAssetFilePath,
  resolveMediaTempDir,
  reviews,
  runScheduledTrashAutoPurge,
  runScheduledUnusedMediaCleanup,
  storeMediaAsset,
  sweepAbandonedMediaTempFiles,
  user,
} from "./index";

const tempDirs: string[] = [];
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

function createTempDb() {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-cleanup-jobs-test-"));
  tempDirs.push(dir);
  const conn = openDatabase({ dataDir: dir });
  migrateDatabase(conn);
  const now = new Date();
  conn.db
    .insert(user)
    .values({
      id: "user-1",
      name: "Alice",
      email: "alice@example.com",
      emailVerified: true,
      role: "user",
      disabledAt: null,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  const seed = ensureUserCollectionSeeded(conn, "user-1", {
    timezone: "UTC",
    now: Date.UTC(2026, 0, 1, 0, 0, 0),
  });
  return { conn, seed };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("@openstudy/db scheduled cleanup jobs (Trash auto-purge, unused Media GC, temp sweep)", () => {
  test("auto-purges expired Trash items past configurable retentionDays while keeping newer Trash items and preserving Reviews & Attempts", () => {
    const { conn, seed } = createTempDb();
    try {
      const t0 = Date.UTC(2026, 0, 1, 0, 0, 0);
      const basicNtId = seed.standardNoteTypeIds.basic;
      const basicTplId =
        getCollectionOverview(conn, seed.collectionId, { now: t0 })?.noteTypes.find(
          (nt) => nt.id === basicNtId,
        )?.cardTemplates[0]?.id ?? "";

      // Create two Notes (note-old and note-recent)
      for (const id of ["old", "recent"]) {
        expect(
          executeCollectionCommand(
            conn,
            {
              schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
              operationId: `create-${id}`,
              collectionId: seed.collectionId,
              command: {
                type: "note.create",
                payload: {
                  id: `note-${id}`,
                  noteTypeId: basicNtId,
                  fields: { Front: `Q ${id}`, Back: `A ${id}` },
                  tags: [],
                  cards: [
                    { id: `card-${id}`, generationKey: basicTplId, deckId: seed.defaultDeckId },
                  ],
                },
              },
            },
            { actorUserId: "user-1", now: t0 },
          ).ok,
        ).toBe(true);
      }

      // Record Attempt + Review on card-old
      const initSched = createInitialSchedulingState(0);
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "att-old",
            collectionId: seed.collectionId,
            command: {
              type: "attempt.create",
              payload: {
                id: "attempt-old",
                cardId: "card-old",
                seed: "s1",
                submittedAnswer: "A old",
                gradingResult: { passed: true, expected: "A old", submitted: "A old" },
                createdAt: t0 + 1000,
              },
            },
          },
          { actorUserId: "user-1", now: t0 + 1000 },
        ).ok,
      ).toBe(true);

      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "rev-old",
            collectionId: seed.collectionId,
            command: {
              type: "review.record",
              payload: {
                id: "review-old",
                cardId: "card-old",
                attemptId: "attempt-old",
                reviewedAt: t0 + 2000,
                studyDay: "2026-01-01",
                kind: "learn",
                rating: 3,
                durationMs: 1200,
                cardStateBefore: "new",
                scheduledDaysBefore: null,
                elapsedDays: 0,
                stateBefore: {
                  scheduling: initSched,
                  buriedSiblingIds: [],
                  addedLeechTag: false,
                },
                nextScheduling: { ...initSched, state: "learning", reps: 1 },
              },
            },
          },
          { actorUserId: "user-1", now: t0 + 2000 },
        ).ok,
      ).toBe(true);

      // Trash note-old on Day 1, and note-recent on Day 20
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "trash-old",
            collectionId: seed.collectionId,
            command: { type: "note.trash", payload: { id: "note-old" } },
          },
          { actorUserId: "user-1", now: t0 + 1 * MS_PER_DAY },
        ).ok,
      ).toBe(true);

      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "trash-recent",
            collectionId: seed.collectionId,
            command: { type: "note.trash", payload: { id: "note-recent" } },
          },
          { actorUserId: "user-1", now: t0 + 20 * MS_PER_DAY },
        ).ok,
      ).toBe(true);

      // On Day 29 (default retention = 30d), neither item is expired yet
      const day29 = runScheduledTrashAutoPurge(conn, { now: t0 + 29 * MS_PER_DAY });
      expect(day29.collectionsPurged).toBe(0);
      expect(conn.db.select().from(notes).where(eq(notes.id, "note-old")).get()).toBeDefined();

      // On Day 31, note-old (trashed Day 1 -> 30d elapsed) is purged; note-recent (11d old) stays!
      const day31 = runScheduledTrashAutoPurge(conn, { now: t0 + 31 * MS_PER_DAY });
      expect(day31.collectionsPurged).toBe(1);
      expect(day31.purgedEntityCount).toBeGreaterThanOrEqual(2);
      expect(conn.db.select().from(notes).where(eq(notes.id, "note-old")).get()).toBeUndefined();
      expect(conn.db.select().from(cards).where(eq(cards.id, "card-old")).get()).toBeUndefined();
      expect(conn.db.select().from(notes).where(eq(notes.id, "note-recent")).get()).toBeDefined();

      // Review & Attempt rows MUST remain permanently intact with cardId = NULL
      const keptAttempt = conn.db
        .select()
        .from(attempts)
        .where(eq(attempts.id, "attempt-old"))
        .get();
      const keptReview = conn.db.select().from(reviews).where(eq(reviews.id, "review-old")).get();
      expect(keptAttempt?.cardId).toBeNull();
      expect(keptReview?.cardId).toBeNull();
      expect(keptReview?.attemptId).toBe("attempt-old");

      // Lower retention to 7 days -> note-recent (now 11d old) is immediately eligible on next run
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "set-ret-7",
            collectionId: seed.collectionId,
            command: {
              type: "collection.update_preferences",
              payload: { trashRetentionDays: 7 },
            },
          },
          { actorUserId: "user-1", now: t0 + 31 * MS_PER_DAY },
        ).ok,
      ).toBe(true);

      const day31Custom = runScheduledTrashAutoPurge(conn, { now: t0 + 31 * MS_PER_DAY + 1000 });
      expect(day31Custom.collectionsPurged).toBe(1);
      expect(conn.db.select().from(notes).where(eq(notes.id, "note-recent")).get()).toBeUndefined();
    } finally {
      conn.close();
    }
  });

  test("unused-media cleanup pins assets referenced by active Notes, trashed Notes, and Note Types, respects 24h upload grace window, and runs at configured local hour", async () => {
    const { conn, seed } = createTempDb();
    try {
      const t0 = Date.UTC(2026, 0, 1, 0, 0, 0);
      const png = createTestPngBytes();
      const basicNtId = seed.standardNoteTypeIds.basic;
      const basicNt = getCollectionOverview(conn, seed.collectionId, { now: t0 })?.noteTypes.find(
        (nt) => nt.id === basicNtId,
      );
      const basicTplId = basicNt?.cardTemplates[0]?.id ?? "";

      // Upload 5 assets at t0:
      // 1. active-note asset
      // 2. trashed-note asset
      // 3. note-type CSS/template asset
      // 4. unreferenced-old asset (uploaded at t0)
      // 5. unreferenced-fresh asset (uploaded 2h before cleanup -> inside 24h grace window)
      const uploadIds = [
        { id: "asset-active", at: t0 },
        { id: "asset-trashed", at: t0 },
        { id: "asset-template", at: t0, isStatic: true },
        { id: "asset-unused-old", at: t0 },
        { id: "asset-unused-fresh", at: t0 + 46 * MS_PER_HOUR },
      ];
      for (const item of uploadIds) {
        const stored = await storeMediaAsset(conn, {
          id: item.id,
          collectionId: seed.collectionId,
          actorUserId: "user-1",
          originalFilename: `${item.id}.png`,
          mimeType: "image/png",
          bytes: png,
          maxBytes: 1024 * 1024,
          isStaticTemplateAsset: item.isStatic,
          now: item.at,
        });
        expect(stored.ok).toBe(true);
      }

      // Reference asset-template in Note Type CSS
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "nt-css-media",
            collectionId: seed.collectionId,
            command: {
              type: "note_type.update",
              payload: {
                id: basicNtId,
                css: `.card { background-image: url("openstudy-media://asset-template"); }`,
              },
            },
          },
          { actorUserId: "user-1", now: t0 },
        ).ok,
      ).toBe(true);

      // Reference asset-active in an active Note
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "note-active-media",
            collectionId: seed.collectionId,
            command: {
              type: "note.create",
              payload: {
                id: "note-active",
                noteTypeId: basicNtId,
                fields: { Front: `<img src="openstudy-media://asset-active">`, Back: "B" },
                tags: [],
                cards: [
                  { id: "card-active", generationKey: basicTplId, deckId: seed.defaultDeckId },
                ],
              },
            },
          },
          { actorUserId: "user-1", now: t0 },
        ).ok,
      ).toBe(true);

      // Reference asset-trashed in a Note and move that Note to Trash
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "note-trashed-media",
            collectionId: seed.collectionId,
            command: {
              type: "note.create",
              payload: {
                id: "note-trashed",
                noteTypeId: basicNtId,
                fields: { Front: `<img src="openstudy-media://asset-trashed">`, Back: "B" },
                tags: [],
                cards: [
                  { id: "card-trashed", generationKey: basicTplId, deckId: seed.defaultDeckId },
                ],
              },
            },
          },
          { actorUserId: "user-1", now: t0 },
        ).ok,
      ).toBe(true);

      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "trash-note-media",
            collectionId: seed.collectionId,
            command: { type: "note.trash", payload: { id: "note-trashed" } },
          },
          { actorUserId: "user-1", now: t0 + MS_PER_HOUR },
        ).ok,
      ).toBe(true);

      // Non-midnight hour (14:00 UTC) when default schedule is midnight (0) -> skipped!
      const nonMidnight = runScheduledUnusedMediaCleanup(conn, {
        now: Date.UTC(2026, 0, 3, 14, 0, 0),
      });
      expect(nonMidnight.deletedAssetCount).toBe(0);
      expect(getMediaAssetById(conn, seed.collectionId, "asset-unused-old")).not.toBeNull();

      // Midnight on Day 3 (48h after t0; asset-unused-fresh is only 2h old)
      const midnightDay3 = Date.UTC(2026, 0, 3, 0, 10, 0);
      const runAtMidnight = runScheduledUnusedMediaCleanup(conn, { now: midnightDay3 });
      expect(runAtMidnight.deletedAssetCount).toBe(1);
      expect(runAtMidnight.deletedAssetIds).toEqual(["asset-unused-old"]);

      // Verify asset-unused-old deleted from both SQLite AND disk
      expect(getMediaAssetById(conn, seed.collectionId, "asset-unused-old")).toBeNull();
      expect(
        existsSync(
          resolveMediaAssetFilePath(conn.paths.mediaDir, seed.collectionId, "asset-unused-old"),
        ),
      ).toBe(false);

      // Verify all pinned assets AND the 24h-grace fresh upload are preserved!
      for (const keepId of [
        "asset-active",
        "asset-trashed",
        "asset-template",
        "asset-unused-fresh",
      ]) {
        expect(getMediaAssetById(conn, seed.collectionId, keepId)).not.toBeNull();
        expect(
          existsSync(resolveMediaAssetFilePath(conn.paths.mediaDir, seed.collectionId, keepId)),
        ).toBe(true);
      }

      // Permanently purge note-trashed -> now asset-trashed is unreferenced & past grace window -> deleted!
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "purge-note-trashed",
            collectionId: seed.collectionId,
            command: { type: "trash.purge_items", payload: { noteIds: ["note-trashed"] } },
          },
          { actorUserId: "user-1", now: midnightDay3 + 1000 },
        ).ok,
      ).toBe(true);

      const midnightDay4 = Date.UTC(2026, 0, 4, 0, 5, 0);
      const runDay4 = runScheduledUnusedMediaCleanup(conn, { now: midnightDay4 });
      expect([...runDay4.deletedAssetIds].sort()).toEqual(["asset-trashed", "asset-unused-fresh"]);
    } finally {
      conn.close();
    }
  });

  test("sweeps abandoned unpublished .part temp files separately from published Media Assets", async () => {
    const { conn, seed } = createTempDb();
    try {
      const t0 = Date.UTC(2026, 0, 2, 12, 0, 0);
      const png = createTestPngBytes();

      // Store one published asset so we prove published files are never touched
      const stored = await storeMediaAsset(conn, {
        id: "published-1",
        collectionId: seed.collectionId,
        actorUserId: "user-1",
        originalFilename: "photo.png",
        mimeType: "image/png",
        bytes: png,
        maxBytes: 1024 * 1024,
        now: t0,
      });
      expect(stored.ok).toBe(true);

      const tempDir = resolveMediaTempDir(conn.paths.mediaDir);
      mkdirSync(tempDir, { recursive: true });
      const oldPart = join(tempDir, "abandoned-upload.part");
      const freshPart = join(tempDir, "inflight-upload.part");
      writeFileSync(oldPart, "partial-bytes");
      writeFileSync(freshPart, "active-bytes");

      // Set oldPart mtime to 2 hours ago, freshPart to 5 minutes ago
      const oldTime = new Date(t0 - 2 * MS_PER_HOUR);
      const freshTime = new Date(t0 - 5 * 60_000);
      utimesSync(oldPart, oldTime, oldTime);
      utimesSync(freshPart, freshTime, freshTime);

      const sweep = sweepAbandonedMediaTempFiles(conn.paths.mediaDir, { now: t0 });
      expect(sweep.sweptCount).toBe(1);
      expect(existsSync(oldPart)).toBe(false);
      expect(existsSync(freshPart)).toBe(true);
      expect(
        existsSync(
          resolveMediaAssetFilePath(conn.paths.mediaDir, seed.collectionId, "published-1"),
        ),
      ).toBe(true);
    } finally {
      conn.close();
    }
  });
});
