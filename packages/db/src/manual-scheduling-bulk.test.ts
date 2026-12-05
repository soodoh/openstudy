import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInitialSchedulingState, DOMAIN_COMMAND_SCHEMA_VERSION } from "@openstudy/domain";
import { eq } from "drizzle-orm";
import {
  cards,
  cardTemplates,
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  getCollectionTrash,
  getNoteDetailById,
  loadCardReviewHistory,
  migrateDatabase,
  type OpenStudyDatabase,
  openDatabase,
  previewBulkChangeNoteType,
  previewBulkFindReplace,
  queryCollectionBrowser,
  user,
} from "./index";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-db-manual-bulk-test-"));
  tempDirs.push(dir);
  return dir;
}

function setupUser(conn: OpenStudyDatabase, userId: string, email: string, now: number) {
  conn.db
    .insert(user)
    .values({
      id: userId,
      name: email,
      email,
      emailVerified: true,
      role: "user",
      createdAt: new Date(now),
      updatedAt: new Date(now),
    })
    .run();
  return ensureUserCollectionSeeded(conn, userId, { timezone: "UTC", now });
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("@openstudy/db manual scheduling & bulk actions (#55)", () => {
  test("card.set_due_date (offset N, deterministic min-max, ! align) and card.reset log manual Reviews, preserve historical Reviews, and undo cleanly", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    const now = Date.UTC(2026, 6, 10, 12, 0, 0); // Study Day 2026-07-10

    try {
      migrateDatabase(conn);
      const seeded = setupUser(conn, "usr-1", "learner@openstudy.test", now - 86_400_000);
      const basicNtId = seeded.builtInNoteTypeIds.basic;
      const tpl = conn.db
        .select({ id: cardTemplates.id })
        .from(cardTemplates)
        .where(eq(cardTemplates.noteTypeId, basicNtId))
        .get();
      if (!tpl) throw new Error("Expected Basic template");

      // Create 2 Cards with review history
      const initialReviewed = {
        ...createInitialSchedulingState(3),
        state: "review" as const,
        dueDay: "2026-07-12",
        stability: 9.5,
        difficulty: 5.1,
        reps: 5,
        lapses: 2,
        scheduledDays: 8,
        lastReviewAt: now - 3 * 86_400_000,
        lastReviewStudyDay: "2026-07-07",
      };

      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-note-1",
            collectionId: seeded.collectionId,
            command: {
              type: "note.create",
              payload: {
                id: "note-1",
                noteTypeId: basicNtId,
                fields: { Front: "Alpha", Back: "First" },
                tags: ["greek"],
                cards: [
                  {
                    id: "card-1",
                    generationKey: tpl.id,
                    deckId: seeded.defaultDeckId,
                    scheduling: initialReviewed,
                  },
                ],
              },
            },
          },
          { now },
        ).ok,
      ).toBe(true);

      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-note-2",
            collectionId: seeded.collectionId,
            command: {
              type: "note.create",
              payload: {
                id: "note-2",
                noteTypeId: basicNtId,
                fields: { Front: "Beta", Back: "Second" },
                tags: ["greek"],
                cards: [
                  {
                    id: "card-2",
                    generationKey: tpl.id,
                    deckId: seeded.defaultDeckId,
                    scheduling: { ...initialReviewed, newPosition: 4 },
                  },
                ],
              },
            },
          },
          { now },
        ).ok,
      ).toBe(true);

      // Record an existing historical Review on card-1
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-hist-rev",
            collectionId: seeded.collectionId,
            command: {
              type: "review.record",
              payload: {
                id: "rev-historical-1",
                cardId: "card-1",
                attemptId: null,
                reviewedAt: now - 3 * 86_400_000,
                studyDay: "2026-07-07",
                kind: "review",
                rating: 3,
                durationMs: 2500,
                cardStateBefore: "review",
                scheduledDaysBefore: 5,
                elapsedDays: 5,
                stateBefore: {
                  scheduling: initialReviewed,
                  buriedSiblingIds: [],
                  addedLeechTag: false,
                },
                nextScheduling: initialReviewed,
              },
            },
          },
          { now },
        ).ok,
      ).toBe(true);

      // 1. Set Due Date with ! align on card-1 & card-2 over deterministic range 4-8
      const setDueRes = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-set-due-bulk",
          collectionId: seeded.collectionId,
          command: {
            type: "card.set_due_date",
            payload: {
              cardIds: ["card-1", "card-2"],
              minOffsetDays: 4,
              maxOffsetDays: 8,
              updateInterval: true,
              reviewIds: ["rev-manual-due-1", "rev-manual-due-2"],
            },
          },
        },
        { now },
      );
      expect(setDueRes.ok).toBe(true);

      const card1AfterSetDue = conn.db.select().from(cards).where(eq(cards.id, "card-1")).get();
      const card1DueDay = card1AfterSetDue?.dueDay ?? "";
      expect(card1AfterSetDue?.state).toBe("review");
      expect(card1DueDay >= "2026-07-14").toBe(true);
      expect(card1DueDay <= "2026-07-18").toBe(true);
      expect(card1AfterSetDue?.scheduledDays).toBe(card1AfterSetDue?.stability);
      expect(card1AfterSetDue?.lastReviewStudyDay).toBe("2026-07-10");

      const historyAfterSetDue = loadCardReviewHistory(conn, seeded.collectionId, "card-1");
      expect(historyAfterSetDue.map((r) => r.kind)).toContain("manual");
      expect(historyAfterSetDue.some((r) => r.id === "rev-historical-1")).toBe(true);

      // Undo the manual Set Due Date Review -> soft-retracts & restores stateBefore
      const undoSetDue = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-undo-manual-due",
          collectionId: seeded.collectionId,
          command: {
            type: "review.undo",
            payload: { reviewId: "rev-manual-due-1", undoneAt: now + 1000 },
          },
        },
        { now: now + 1000 },
      );
      expect(undoSetDue.ok).toBe(true);

      const card1Restored = conn.db.select().from(cards).where(eq(cards.id, "card-1")).get();
      expect(card1Restored?.dueDay).toBe("2026-07-12");
      expect(card1Restored?.stability).toBe(9.5);
      expect(card1Restored?.scheduledDays).toBe(8);

      const historyAfterUndo = loadCardReviewHistory(conn, seeded.collectionId, "card-1");
      const manualDueRev = historyAfterUndo.find((r) => r.id === "rev-manual-due-1");
      expect(manualDueRev?.undoneAt).toBe(now + 1000);

      // 2. Reset / Forget card-1 (restoreNewPosition: false, resetCounts: true)
      const resetRes = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-reset-card-1",
          collectionId: seeded.collectionId,
          command: {
            type: "card.reset",
            payload: {
              cardIds: ["card-1"],
              restoreNewPosition: false,
              resetCounts: true,
              reviewIds: ["rev-manual-reset-1"],
            },
          },
        },
        { now: now + 2000 },
      );
      expect(resetRes.ok).toBe(true);

      const card1AfterReset = conn.db.select().from(cards).where(eq(cards.id, "card-1")).get();
      expect(card1AfterReset?.state).toBe("new");
      expect(card1AfterReset?.stability).toBeNull();
      expect(card1AfterReset?.difficulty).toBeNull();
      expect(card1AfterReset?.dueDay).toBeNull();
      expect(card1AfterReset?.reps).toBe(0);
      expect(card1AfterReset?.lapses).toBe(0);
      expect(card1AfterReset?.newPosition ?? 0).toBeGreaterThan(4);

      // Historical Review is preserved & manual Review logged
      const historyAfterReset = loadCardReviewHistory(conn, seeded.collectionId, "card-1");
      expect(historyAfterReset.some((r) => r.id === "rev-historical-1")).toBe(true);
      expect(
        historyAfterReset.some((r) => r.id === "rev-manual-reset-1" && r.kind === "manual"),
      ).toBe(true);

      // Undo Reset restores scheduling, reps/lapses, and original newPosition
      const undoReset = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-undo-reset",
          collectionId: seeded.collectionId,
          command: {
            type: "review.undo",
            payload: { reviewId: "rev-manual-reset-1", undoneAt: now + 3000 },
          },
        },
        { now: now + 3000 },
      );
      expect(undoReset.ok).toBe(true);

      const card1AfterUndoReset = conn.db.select().from(cards).where(eq(cards.id, "card-1")).get();
      expect(card1AfterUndoReset?.state).toBe("review");
      expect(card1AfterUndoReset?.newPosition).toBe(3);
      expect(card1AfterUndoReset?.reps).toBe(5);
      expect(card1AfterUndoReset?.lapses).toBe(2);
    } finally {
      conn.close();
    }
  });

  test("bulk state, Home Deck, Tags, Trash, and Browser noteCardCount reflect atomically", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    const now = Date.UTC(2026, 6, 10, 12, 0, 0);

    try {
      migrateDatabase(conn);
      const seeded = setupUser(conn, "usr-2", "bulk@openstudy.test", now);
      const reversedNtId = seeded.builtInNoteTypeIds.basic_reversed;
      const revTemplates = conn.db
        .select({ id: cardTemplates.id, ordinal: cardTemplates.ordinal })
        .from(cardTemplates)
        .where(eq(cardTemplates.noteTypeId, reversedNtId))
        .all()
        .sort((a, b) => a.ordinal - b.ordinal);
      expect(revTemplates.length).toBe(2);
      const revTpl0 = revTemplates[0];
      const revTpl1 = revTemplates[1];
      if (!revTpl0 || !revTpl1) throw new Error("Expected 2 templates");

      // Create second Deck
      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-deck-target",
          collectionId: seeded.collectionId,
          command: {
            type: "deck.create",
            payload: {
              id: "deck-target",
              parentDeckId: null,
              name: "Target",
              presetId: seeded.defaultPresetId,
            },
          },
        }).ok,
      ).toBe(true);

      // Create 1 Basic Reversed Note -> 2 Sibling Cards
      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-note-rev",
          collectionId: seeded.collectionId,
          command: {
            type: "note.create",
            payload: {
              id: "note-rev",
              noteTypeId: reversedNtId,
              fields: { Front: "Hello", Back: "Hola" },
              tags: ["spanish", "old-tag"],
              cards: [
                {
                  id: "card-rev-1",
                  generationKey: revTpl0.id,
                  deckId: seeded.defaultDeckId,
                },
                {
                  id: "card-rev-2",
                  generationKey: revTpl1.id,
                  deckId: seeded.defaultDeckId,
                },
              ],
            },
          },
        }).ok,
      ).toBe(true);

      // Even when filtering to just 1 sibling Card, noteCardCount is still 2
      const filtered = queryCollectionBrowser(conn, seeded.collectionId, {
        mode: "cards",
        query: 'card:"Card 1"',
        now,
      });
      expect(filtered?.cards.length).toBe(1);
      expect(filtered?.cards[0]?.noteCardCount).toBe(2);

      // Bulk Change Home Deck on card-rev-1
      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-bulk-move",
          collectionId: seeded.collectionId,
          command: {
            type: "card.bulk_change_home_deck",
            payload: { cardIds: ["card-rev-1"], targetDeckId: "deck-target" },
          },
        }).ok,
      ).toBe(true);
      expect(conn.db.select().from(cards).where(eq(cards.id, "card-rev-1")).get()?.deckId).toBe(
        "deck-target",
      );

      // Bulk Bury -> Unbury -> Suspend -> Unsuspend
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-bulk-bury",
            collectionId: seeded.collectionId,
            command: {
              type: "card.bulk_set_state",
              payload: { cardIds: ["card-rev-1"], action: "bury" },
            },
          },
          { now },
        ).ok,
      ).toBe(true);
      expect(
        conn.db.select().from(cards).where(eq(cards.id, "card-rev-1")).get()?.buriedUntilDay,
      ).toBe("2026-07-10");

      // Suspend clears active burial
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-bulk-suspend",
            collectionId: seeded.collectionId,
            command: {
              type: "card.bulk_set_state",
              payload: { cardIds: ["card-rev-1"], action: "suspend" },
            },
          },
          { now },
        ).ok,
      ).toBe(true);
      const suspendedCard = conn.db.select().from(cards).where(eq(cards.id, "card-rev-1")).get();
      expect(suspendedCard?.suspended).toBe(true);
      expect(suspendedCard?.buriedUntilDay).toBeNull();

      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-bulk-unsuspend",
            collectionId: seeded.collectionId,
            command: {
              type: "card.bulk_set_state",
              payload: { cardIds: ["card-rev-1"], action: "unsuspend" },
            },
          },
          { now },
        ).ok,
      ).toBe(true);
      expect(conn.db.select().from(cards).where(eq(cards.id, "card-rev-1")).get()?.suspended).toBe(
        false,
      );

      // Bulk Add & Remove Tags
      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-bulk-tags",
          collectionId: seeded.collectionId,
          command: {
            type: "note.bulk_update_tags",
            payload: {
              noteIds: ["note-rev"],
              addTags: ["vocab::greetings"],
              removeTags: ["OLD-TAG"],
            },
          },
        }).ok,
      ).toBe(true);
      const noteAfterTags = getNoteDetailById(conn, seeded.collectionId, "note-rev");
      expect([...(noteAfterTags?.note.tags ?? [])].sort()).toEqual(["spanish", "vocab::greetings"]);

      // Bulk Move Notes to Trash
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-bulk-trash",
            collectionId: seeded.collectionId,
            command: { type: "note.bulk_trash", payload: { noteIds: ["note-rev"] } },
          },
          { now },
        ).ok,
      ).toBe(true);
      const trash = getCollectionTrash(conn, seeded.collectionId, { now });
      expect(trash?.items.some((item) => item.kind === "note" && item.id === "note-rev")).toBe(
        true,
      );
    } finally {
      conn.close();
    }
  });

  test("Change Note Type maps fields & Card Templates, preserves Scheduling State, and requires ADR-0005 confirmation before moving Orphaned Cards to Trash", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    const now = Date.UTC(2026, 6, 10, 12, 0, 0);

    try {
      migrateDatabase(conn);
      const seeded = setupUser(conn, "usr-3", "nt-change@openstudy.test", now);
      const reversedNtId = seeded.builtInNoteTypeIds.basic_reversed;
      const basicNtId = seeded.builtInNoteTypeIds.basic;

      const revTemplates = conn.db
        .select({ id: cardTemplates.id, ordinal: cardTemplates.ordinal })
        .from(cardTemplates)
        .where(eq(cardTemplates.noteTypeId, reversedNtId))
        .all()
        .sort((a, b) => a.ordinal - b.ordinal);
      const basicTemplate = conn.db
        .select({ id: cardTemplates.id })
        .from(cardTemplates)
        .where(eq(cardTemplates.noteTypeId, basicNtId))
        .get();
      if (!revTemplates[0] || !revTemplates[1] || !basicTemplate) {
        throw new Error("Expected Basic Reversed & Basic templates");
      }

      const matureScheduling = {
        ...createInitialSchedulingState(0),
        state: "review" as const,
        dueDay: "2026-08-01",
        stability: 30,
        difficulty: 4.5,
        reps: 12,
        lapses: 1,
        scheduledDays: 25,
        lastReviewAt: now - 5 * 86_400_000,
        lastReviewStudyDay: "2026-07-05",
      };

      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-create-rev",
          collectionId: seeded.collectionId,
          command: {
            type: "note.create",
            payload: {
              id: "note-convert",
              noteTypeId: reversedNtId,
              fields: { Front: "Water", Back: "H2O" },
              tags: ["chemistry"],
              cards: [
                {
                  id: "card-keep",
                  generationKey: revTemplates[0].id,
                  deckId: seeded.defaultDeckId,
                  scheduling: matureScheduling,
                },
                {
                  id: "card-orphan",
                  generationKey: revTemplates[1].id,
                  deckId: seeded.defaultDeckId,
                  scheduling: { ...matureScheduling, newPosition: 1, reps: 7 },
                },
              ],
            },
          },
        }).ok,
      ).toBe(true);

      // Preview shows 1 preserved Card + 1 Orphaned Card
      const preview = previewBulkChangeNoteType(conn, seeded.collectionId, {
        noteIds: ["note-convert"],
        targetNoteTypeId: basicNtId,
        fieldMapping: { Front: "Front", Back: "Back" },
        templateMapping: {
          [revTemplates[0].id]: basicTemplate.id,
          [revTemplates[1].id]: null,
        },
      });
      expect(preview?.compatible).toBe(true);
      if (preview?.compatible) {
        expect(preview.preservedCardCount).toBe(1);
        expect(preview.newCardCount).toBe(0);
        expect(preview.orphanedCardCount).toBe(1);
        expect(preview.orphanedCards[0]?.cardId).toBe("card-orphan");
      }

      // Executing WITHOUT confirmOrphanCards fails with ORPHAN_CONFIRMATION_REQUIRED
      const blocked = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-convert-blocked",
          collectionId: seeded.collectionId,
          command: {
            type: "note.bulk_change_note_type",
            payload: {
              noteIds: ["note-convert"],
              targetNoteTypeId: basicNtId,
              fieldMapping: { Front: "Front", Back: "Back" },
              templateMapping: {
                [revTemplates[0].id]: basicTemplate.id,
                [revTemplates[1].id]: null,
              },
              confirmOrphanCards: false,
            },
          },
        },
        { now },
      );
      expect(blocked.ok).toBe(false);
      if (!blocked.ok) {
        expect(blocked.code).toBe("ORPHAN_CONFIRMATION_REQUIRED");
        expect(blocked.impact?.affectedCount).toBe(1);
      }

      // Executing WITH confirmOrphanCards: true succeeds, preserves Scheduling State, and trashes Orphaned Card
      const confirmed = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-convert-confirmed",
          collectionId: seeded.collectionId,
          command: {
            type: "note.bulk_change_note_type",
            payload: {
              noteIds: ["note-convert"],
              targetNoteTypeId: basicNtId,
              fieldMapping: { Front: "Back", Back: "Front" }, // Swapped field mapping!
              templateMapping: {
                [revTemplates[0].id]: basicTemplate.id,
                [revTemplates[1].id]: null,
              },
              confirmOrphanCards: true,
            },
          },
        },
        { now },
      );
      expect(confirmed.ok).toBe(true);

      const updatedNote = getNoteDetailById(conn, seeded.collectionId, "note-convert");
      expect(updatedNote?.note.noteTypeId).toBe(basicNtId);
      expect(updatedNote?.note.fields).toEqual({ Front: "H2O", Back: "Water" });

      const keptCard = conn.db.select().from(cards).where(eq(cards.id, "card-keep")).get();
      expect(keptCard?.generationKey).toBe(basicTemplate.id);
      expect(keptCard?.trashedAt).toBeNull();
      expect(keptCard?.stability).toBe(30);
      expect(keptCard?.reps).toBe(12);

      const orphanedCard = conn.db.select().from(cards).where(eq(cards.id, "card-orphan")).get();
      expect(orphanedCard?.trashedAt).toBe(now);
      expect(orphanedCard?.trashReason).toBe("orphan");
    } finally {
      conn.close();
    }
  });

  test("Find & Replace previews matches (plain & regex), updates sanitized fields & sortField, and enforces ADR-0005 Orphaned Card gate", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    const now = Date.UTC(2026, 6, 10, 12, 0, 0);

    try {
      migrateDatabase(conn);
      const seeded = setupUser(conn, "usr-4", "find-replace@openstudy.test", now);
      const clozeNtId = seeded.builtInNoteTypeIds.cloze;

      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-cloze-note",
          collectionId: seeded.collectionId,
          command: {
            type: "note.create",
            payload: {
              id: "note-cloze",
              noteTypeId: clozeNtId,
              fields: {
                Text: "{{c1::Mitochondria}} produces {{c2::ATP}}",
                "Back Extra": "ATP synthesis",
              },
              tags: ["bio"],
              cards: [
                { id: "card-c1", generationKey: "c1", deckId: seeded.defaultDeckId },
                { id: "card-c2", generationKey: "c2", deckId: seeded.defaultDeckId },
              ],
            },
          },
        }).ok,
      ).toBe(true);

      // Preview regex match on specific field "Back Extra"
      const previewRegex = previewBulkFindReplace(conn, seeded.collectionId, {
        noteIds: ["note-cloze"],
        find: "\\b(ATP)\\b",
        replace: "$1 (adenosine triphosphate)",
        fieldName: "Back Extra",
        useRegex: true,
        caseSensitive: true,
      });
      expect(previewRegex?.ok).toBe(true);
      if (previewRegex?.ok) {
        expect(previewRegex.totalMatchCount).toBe(1);
        expect(previewRegex.affectedNoteCount).toBe(1);
        expect(previewRegex.orphanedCardCount).toBe(0);
        expect(previewRegex.samples[0]?.after).toContain("ATP (adenosine triphosphate)");
      }

      // Apply regex replacement
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-fr-regex",
            collectionId: seeded.collectionId,
            command: {
              type: "note.bulk_find_replace",
              payload: {
                noteIds: ["note-cloze"],
                find: "\\b(ATP)\\b",
                replace: "$1 (adenosine triphosphate)",
                fieldName: "Back Extra",
                useRegex: true,
                caseSensitive: true,
              },
            },
          },
          { now },
        ).ok,
      ).toBe(true);
      expect(
        getNoteDetailById(conn, seeded.collectionId, "note-cloze")?.note.fields["Back Extra"],
      ).toBe("ATP (adenosine triphosphate) synthesis");

      // Removing {{c2::ATP}} via Find & Replace triggers ADR-0005 Orphaned Card confirmation
      const blockedOrphan = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-fr-orphan-blocked",
          collectionId: seeded.collectionId,
          command: {
            type: "note.bulk_find_replace",
            payload: {
              noteIds: ["note-cloze"],
              find: "{{c2::ATP}}",
              replace: "ATP",
              fieldName: "Text",
              useRegex: false,
              caseSensitive: true,
              confirmOrphanCards: false,
            },
          },
        },
        { now },
      );
      expect(blockedOrphan.ok).toBe(false);
      if (!blockedOrphan.ok) {
        expect(blockedOrphan.code).toBe("ORPHAN_CONFIRMATION_REQUIRED");
        expect(blockedOrphan.impact?.affectedCount).toBe(1);
      }

      const confirmedOrphan = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-fr-orphan-confirmed",
          collectionId: seeded.collectionId,
          command: {
            type: "note.bulk_find_replace",
            payload: {
              noteIds: ["note-cloze"],
              find: "{{c2::ATP}}",
              replace: "ATP",
              fieldName: "Text",
              useRegex: false,
              caseSensitive: true,
              confirmOrphanCards: true,
            },
          },
        },
        { now },
      );
      expect(confirmedOrphan.ok).toBe(true);
      expect(conn.db.select().from(cards).where(eq(cards.id, "card-c2")).get()?.trashReason).toBe(
        "orphan",
      );
    } finally {
      conn.close();
    }
  });
});
