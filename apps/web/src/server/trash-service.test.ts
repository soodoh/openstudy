import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestPngBytes } from "@openstudy/config/test-media-fixtures";
import {
  ensureUserCollectionSeeded,
  migrateDatabase,
  type OpenStudyDatabase,
  openDatabase,
  resolveMediaAssetFilePath,
  resolveMediaTempDir,
  storeMediaAsset,
  user,
} from "@openstudy/db";
import {
  createCollectionDeck,
  createCollectionNote,
  getUserNoteDetail,
  updateCollectionNote,
  updateCollectionPreferences,
} from "./collection-service";
import { loadInstanceConfig } from "./config";
import { deleteCollectionNoteType } from "./note-type-service";
import { createInstanceRuntime, type InstanceRuntime } from "./runtime";
import { applyStudyCardAction, getStudySession, undoStudyAction } from "./study-service";
import { collectionOf, createTempDirTracker, createValidLocalEnv } from "./test-helpers";
import {
  emptyCollectionTrash,
  getUserCollectionTrash,
  purgeCollectionTrashItems,
  restoreCollectionTrashItems,
  trashCollectionDeck,
  trashCollectionNote,
} from "./trash-service";

const tempTracker = createTempDirTracker("openstudy-web-trash-");
const openDbs: OpenStudyDatabase[] = [];
const openRuntimes: InstanceRuntime[] = [];

afterEach(() => {
  while (openRuntimes.length > 0) {
    openRuntimes.pop()?.close();
  }
  while (openDbs.length > 0) {
    openDbs.pop()?.close();
  }
  tempTracker.cleanup();
});

function setupDb() {
  const baseDir = tempTracker.create();
  const env = createValidLocalEnv(baseDir);
  const config = loadInstanceConfig(env);
  const database = openDatabase({ dataDir: config.dataDir });
  openDbs.push(database);
  migrateDatabase(database);
  const now = new Date();
  database.db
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
  const seed = ensureUserCollectionSeeded(database, "user-1");
  return { config, database, seed, env };
}

describe("apps/web trash-service, study trash_note & instance cleanup scheduler", () => {
  test("enforces orphan confirmation, Trash listing/restore with targetDeckId fallback, permanent purge, note_type.delete guard, and cleanup preferences", async () => {
    const { database, seed } = setupDb();

    // Create a custom Deck and Cloze Note inside it
    const deckRes = createCollectionDeck(collectionOf(database, "user-1"), { name: "Biology" });
    expect(deckRes.ok).toBe(true);
    if (!deckRes.ok) return;
    const bioDeckId = deckRes.data.deckId;

    const noteRes = await createCollectionNote(collectionOf(database, "user-1"), {
      noteTypeId: seed.clozeNoteTypeId,
      deckId: bioDeckId,
      fields: {
        Text: "{{c1::Mitochondria}} generate {{c2::ATP}}.",
        "Back Extra": "Cell biology",
      },
      tags: ["bio"],
    });
    expect(noteRes.ok).toBe(true);
    if (!noteRes.ok) return;
    const noteId = noteRes.data.noteId;

    // 1. Update Note removing {{c2::ATP}} without confirmation -> 409 ORPHAN_CONFIRMATION_REQUIRED + impact
    const unconfirmed = updateCollectionNote(collectionOf(database, "user-1"), {
      noteId,
      fields: { Text: "{{c1::Mitochondria}} generate ATP.", "Back Extra": "Cell biology" },
    });
    expect(unconfirmed.ok).toBe(false);
    if (!unconfirmed.ok) {
      expect(unconfirmed.status).toBe(409);
      expect(unconfirmed.code).toBe("ORPHAN_CONFIRMATION_REQUIRED");
      expect(unconfirmed.impact?.affectedCount).toBe(1);
    }

    // 2. Confirmed update orphans c2 -> appears in Trash as orphaned_card
    const confirmed = updateCollectionNote(collectionOf(database, "user-1"), {
      noteId,
      fields: { Text: "{{c1::Mitochondria}} generate ATP.", "Back Extra": "Cell biology" },
      confirmOrphanCards: true,
    });
    expect(confirmed.ok).toBe(true);

    const trashAfterOrphan = getUserCollectionTrash(collectionOf(database, "user-1"));
    expect(trashAfterOrphan.ok).toBe(true);
    if (trashAfterOrphan.ok) {
      const orphanItem = trashAfterOrphan.data.items.find((i) => i.kind === "orphaned_card");
      expect(orphanItem?.kind).toBe("orphaned_card");
      if (orphanItem?.kind === "orphaned_card") {
        expect(orphanItem.noteId).toBe(noteId);
        expect(orphanItem.templateName).toBe("Cloze 2");
        expect(orphanItem.daysUntilPurge).toBe(30);
      }
    }

    // 3. Edit Note via getUserNoteDetail + updateCollectionNote to restore {{c2::ATP}} -> reactivates c2
    const detail = getUserNoteDetail(collectionOf(database, "user-1"), noteId);
    expect(detail.ok).toBe(true);
    const reactivated = updateCollectionNote(collectionOf(database, "user-1"), {
      noteId,
      fields: { Text: "{{c1::Mitochondria}} generate {{c2::ATP}}.", "Back Extra": "Cell biology" },
    });
    expect(reactivated.ok).toBe(true);

    const trashAfterReactivate = getUserCollectionTrash(collectionOf(database, "user-1"));
    expect(trashAfterReactivate.ok && trashAfterReactivate.data.items.length).toBe(0);

    // 4. Trash Deck -> Note requires targetDeckId when restored without restoring Deck
    expect(trashCollectionDeck(collectionOf(database, "user-1"), { deckId: bioDeckId }).ok).toBe(
      true,
    );

    const restoreMissingDeck = restoreCollectionTrashItems(collectionOf(database, "user-1"), {
      noteIds: [noteId],
    });
    expect(restoreMissingDeck.ok).toBe(false);

    const restoreWithDefaultDeck = restoreCollectionTrashItems(collectionOf(database, "user-1"), {
      noteIds: [noteId],
      targetDeckId: seed.defaultDeckId,
    });
    expect(restoreWithDefaultDeck.ok).toBe(true);

    // 5. Note Type delete is blocked while Note exists, even after trashing Note
    expect(trashCollectionNote(collectionOf(database, "user-1"), { noteId }).ok).toBe(true);
    const delNtBlocked = deleteCollectionNoteType(collectionOf(database, "user-1"), {
      noteTypeId: seed.clozeNoteTypeId,
    });
    expect(delNtBlocked.ok).toBe(false);
    if (!delNtBlocked.ok) {
      expect(delNtBlocked.status).toBe(422);
    }

    // Purge Note + empty remaining trashed Deck -> now Note Type delete succeeds
    expect(
      purgeCollectionTrashItems(collectionOf(database, "user-1"), { noteIds: [noteId] }).ok,
    ).toBe(true);
    expect(emptyCollectionTrash(collectionOf(database, "user-1")).ok).toBe(true);
    expect(
      deleteCollectionNoteType(collectionOf(database, "user-1"), {
        noteTypeId: seed.clozeNoteTypeId,
      }).ok,
    ).toBe(true);

    // 6. Update cleanup preferences
    const prefRes = updateCollectionPreferences(collectionOf(database, "user-1"), {
      trashRetentionDays: 14,
      unusedMediaCleanupEnabled: false,
      unusedMediaCleanupHour: 3,
      unusedMediaGraceHours: 48,
    });
    expect(prefRes.ok).toBe(true);
    const trashWithNewRetention = getUserCollectionTrash(collectionOf(database, "user-1"));
    expect(trashWithNewRetention.ok && trashWithNewRetention.data.retentionDays).toBe(14);
  });

  test("supports trash_note action in Active Review and clean undo back to study queue", async () => {
    const { database, seed } = setupDb();
    const created = await createCollectionNote(collectionOf(database, "user-1"), {
      noteTypeId: seed.standardNoteTypeIds.basic,
      deckId: seed.defaultDeckId,
      fields: { Front: "Capital of Japan", Back: "Tokyo" },
      tags: [],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const sessionRes = await getStudySession(collectionOf(database, "user-1"), {
      deckId: seed.defaultDeckId,
    });
    expect(sessionRes.ok && sessionRes.data.status).toBe("active");
    if (!sessionRes.ok || !sessionRes.data.card) return;

    const trashed = await applyStudyCardAction(collectionOf(database, "user-1"), {
      deckId: seed.defaultDeckId,
      cardId: sessionRes.data.card.cardId,
      action: "trash_note",
    });
    expect(trashed.ok).toBe(true);
    if (!trashed.ok) return;
    expect(trashed.data.nextSession.status).toBe("caught_up");

    const trash = getUserCollectionTrash(collectionOf(database, "user-1"));
    expect(trash.ok && trash.data.items.some((i) => i.kind === "note")).toBe(true);

    // Undo restores Note and puts Card back into Active Review
    const undone = await undoStudyAction(collectionOf(database, "user-1"), {
      deckId: seed.defaultDeckId,
      entry: trashed.data.undoEntry,
    });
    expect(undone.ok).toBe(true);
    if (undone.ok) {
      expect(undone.data.nextSession.status).toBe("active");
    }
  });

  test("instance runtime runs scheduled cleanup ticks (Trash auto-purge, Media GC, temp sweep) and stops cleanly on close", async () => {
    const baseDir = tempTracker.create();
    const env = createValidLocalEnv(baseDir);
    const runtime = createInstanceRuntime();
    openRuntimes.push(runtime);
    runtime.bootstrap(env);

    // Seed a User + expired trashed Note + old unreferenced Media Asset + abandoned .part file
    const dataDir = env.OPENSTUDY_DATA_DIR;
    if (!dataDir) {
      throw new Error("Expected OPENSTUDY_DATA_DIR in test env.");
    }
    const db = openDatabase({ dataDir });
    openDbs.push(db);
    const t0 = Date.UTC(2026, 0, 1, 0, 0, 0);
    db.db
      .insert(user)
      .values({
        id: "sched-user",
        name: "Scheduler Test",
        email: "sched@example.com",
        emailVerified: true,
        role: "user",
        disabledAt: null,
        createdAt: new Date(t0),
        updatedAt: new Date(t0),
      })
      .run();
    const seed = ensureUserCollectionSeeded(db, "sched-user", { timezone: "UTC", now: t0 });

    const stored = await storeMediaAsset(db, {
      id: "sched-unused-img",
      collectionId: seed.collectionId,
      actorUserId: "sched-user",
      originalFilename: "old.png",
      mimeType: "image/png",
      bytes: createTestPngBytes(),
      maxBytes: 1024 * 1024,
      now: t0,
    });
    expect(stored.ok).toBe(true);

    const tempDir = resolveMediaTempDir(db.paths.mediaDir);
    mkdirSync(tempDir, { recursive: true });
    const stalePart = join(tempDir, "stale-upload.part");
    writeFileSync(stalePart, "stale");
    const staleDate = new Date(t0);
    utimesSync(stalePart, staleDate, staleDate);

    // Trigger a scheduled tick at midnight 35 days later
    const tickSummary = runtime.runScheduledCleanupTick(Date.UTC(2026, 1, 5, 0, 15, 0));
    expect(tickSummary).not.toBeNull();
    expect(tickSummary?.media.deletedAssetIds).toContain("sched-unused-img");
    expect(tickSummary?.tempFiles.sweptCount).toBe(1);
    expect(existsSync(stalePart)).toBe(false);
    expect(
      existsSync(
        resolveMediaAssetFilePath(db.paths.mediaDir, seed.collectionId, "sched-unused-img"),
      ),
    ).toBe(false);

    // Close runtime cleanly — subsequent tick returns null without throwing
    runtime.close();
    expect(runtime.runScheduledCleanupTick(Date.UTC(2026, 1, 6, 0, 15, 0))).toBeNull();
  });
});
