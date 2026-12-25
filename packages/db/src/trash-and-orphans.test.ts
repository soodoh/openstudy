import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createInitialSchedulingState,
  DEFAULT_TRASH_RETENTION_DAYS,
  DEFAULT_UNUSED_MEDIA_CLEANUP_ENABLED,
  DEFAULT_UNUSED_MEDIA_CLEANUP_HOUR,
  DEFAULT_UNUSED_MEDIA_GRACE_HOURS,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  type DomainCommand,
} from "@openstudy/domain";
import { eq } from "drizzle-orm";
import {
  attempts,
  cards,
  cardTemplates,
  decks,
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  getCollectionByUserId,
  getCollectionOverview,
  getCollectionTrash,
  migrateDatabase,
  notes,
  noteTypes,
  openDatabase,
  reviews,
  user,
} from "./index";

const tempDirs: string[] = [];

function createTempDb() {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-trash-orphans-test-"));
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
    now: 1_750_000_000_000,
    timezone: "UTC",
  });
  return { conn, seed };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("@openstudy/db Orphaned Card reconciliation, unified Trash & Review-preserving purge", () => {
  test("enforces Orphaned Card confirmation in note.update and reactivates with FSRS Scheduling State intact (Cloze & Standard)", () => {
    const { conn, seed } = createTempDb();
    try {
      const t0 = 1_750_000_000_000;
      const createRes = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-create-cloze",
          collectionId: seed.collectionId,
          command: {
            type: "note.create",
            payload: {
              id: "note-cloze-1",
              noteTypeId: seed.clozeNoteTypeId,
              fields: {
                Text: "{{c1::Paris}} is the capital of {{c2::France}}.",
                "Back Extra": "Geography",
              },
              tags: ["geo"],
              cards: [
                {
                  id: "card-c1",
                  generationKey: "c1",
                  deckId: seed.defaultDeckId,
                },
                {
                  id: "card-c2",
                  generationKey: "c2",
                  deckId: seed.defaultDeckId,
                  scheduling: {
                    ...createInitialSchedulingState(1),
                    state: "review",
                    dueDay: "2026-07-01",
                    stability: 14.5,
                    difficulty: 4.8,
                    reps: 7,
                    lapses: 1,
                    scheduledDays: 14,
                    lastReviewAt: t0 - 86_400_000,
                    lastReviewStudyDay: "2026-06-17",
                  },
                },
              ],
            },
          },
        },
        { actorUserId: "user-1", now: t0 },
      );
      expect(createRes.ok).toBe(true);

      // 1. Editing Note to remove {{c2::...}} without confirmation is rejected with structured impact payload
      const unconfirmed = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-orphan-unconfirmed",
          collectionId: seed.collectionId,
          command: {
            type: "note.update",
            payload: {
              id: "note-cloze-1",
              fields: {
                Text: "{{c1::Paris}} is the capital of France.",
                "Back Extra": "Geography",
              },
            },
          },
        },
        { actorUserId: "user-1", now: t0 + 1000 },
      );
      expect(unconfirmed.ok).toBe(false);
      if (!unconfirmed.ok) {
        expect(unconfirmed.code).toBe("ORPHAN_CONFIRMATION_REQUIRED");
        expect(unconfirmed.impact).toEqual({
          kind: "orphan_cards_confirmation_required",
          affectedCount: 1,
          affectedCards: [
            {
              cardId: "card-c2",
              noteId: "note-cloze-1",
              generationKey: "c2",
              templateName: "Cloze 2",
              deckId: seed.defaultDeckId,
            },
          ],
        });
      }

      // Verify card-c2 is still active after rejected save
      const cardBeforeConfirm = conn.db.select().from(cards).where(eq(cards.id, "card-c2")).get();
      expect(cardBeforeConfirm?.trashedAt).toBeNull();

      // 2. Confirmed save moves card-c2 to Trash with trashReason = "orphan" and creates c3 if added
      const confirmed = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-orphan-confirmed",
          collectionId: seed.collectionId,
          command: {
            type: "note.update",
            payload: {
              id: "note-cloze-1",
              fields: {
                Text: "{{c1::Paris}} is in {{c3::Europe}}.",
                "Back Extra": "Geography",
              },
              confirmOrphanCards: true,
            },
          },
        },
        { actorUserId: "user-1", now: t0 + 2000 },
      );
      expect(confirmed.ok).toBe(true);

      const noteRow = conn.db.select().from(notes).where(eq(notes.id, "note-cloze-1")).get();
      expect(noteRow?.trashedAt).toBeNull();

      const c1 = conn.db.select().from(cards).where(eq(cards.id, "card-c1")).get();
      const c2 = conn.db.select().from(cards).where(eq(cards.id, "card-c2")).get();
      const allNoteCards = conn.db
        .select()
        .from(cards)
        .where(eq(cards.noteId, "note-cloze-1"))
        .all();
      const c3 = allNoteCards.find((c) => c.generationKey === "c3");

      expect(c1?.trashedAt).toBeNull();
      expect(c2?.trashedAt).toBe(t0 + 2000);
      expect(c2?.trashReason).toBe("orphan");
      expect(c3).toBeDefined();
      expect(c3?.trashedAt).toBeNull();
      expect(c3?.deckId).toBe(seed.defaultDeckId);

      // Direct card.restore must reject an Orphaned Card (must edit Note to restore trigger)
      const directRestore = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-direct-restore-orphan",
          collectionId: seed.collectionId,
          command: { type: "card.restore", payload: { id: "card-c2" } },
        },
        { actorUserId: "user-1", now: t0 + 2500 },
      );
      expect(directRestore.ok).toBe(false);
      if (!directRestore.ok) {
        expect(directRestore.code).toBe("INVARIANT_VIOLATION");
      }

      // 3. Restoring {{c2::...}} before permanent purge reactivates the exact card-c2 with FSRS state intact
      const reactivate = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-reactivate-c2",
          collectionId: seed.collectionId,
          command: {
            type: "note.update",
            payload: {
              id: "note-cloze-1",
              fields: {
                Text: "{{c1::Paris}} is the capital of {{c2::France}} in {{c3::Europe}}.",
                "Back Extra": "Geography",
              },
            },
          },
        },
        { actorUserId: "user-1", now: t0 + 3000 },
      );
      expect(reactivate.ok).toBe(true);

      const c2Restored = conn.db.select().from(cards).where(eq(cards.id, "card-c2")).get();
      expect(c2Restored?.trashedAt).toBeNull();
      expect(c2Restored?.trashReason).toBeNull();
      expect(c2Restored?.state).toBe("review");
      expect(c2Restored?.dueDay).toBe("2026-07-01");
      expect(c2Restored?.stability).toBe(14.5);
      expect(c2Restored?.difficulty).toBe(4.8);
      expect(c2Restored?.reps).toBe(7);
      expect(c2Restored?.lapses).toBe(1);
      expect(c2Restored?.scheduledDays).toBe(14);
    } finally {
      conn.close();
    }
  });

  test("handles Deck trash with sibling Note survival, Deck restore without resurrecting orphans, target Home Deck fallback, and Note Type delete guard", () => {
    const { conn, seed } = createTempDb();
    try {
      const t0 = 1_750_000_000_000;
      const optRevNtId = seed.standardNoteTypeIds.basic_optional_reversed;
      const overview = getCollectionOverview(conn, seed.collectionId, { now: t0 });
      const optRevNt = overview?.noteTypes.find((nt) => nt.id === optRevNtId);
      expect(optRevNt).toBeDefined();
      const tpl1 = optRevNt?.cardTemplates[0]?.id ?? "";
      const tpl2 = optRevNt?.cardTemplates[1]?.id ?? "";

      // Create Deck A -> Subdeck A1, and Deck B
      for (const cmd of [
        {
          op: "d-a",
          cmd: {
            type: "deck.create" as const,
            payload: {
              id: "deck-a",
              parentDeckId: null,
              name: "Languages",
              presetId: seed.defaultPresetId,
            },
          },
        },
        {
          op: "d-a1",
          cmd: {
            type: "deck.create" as const,
            payload: {
              id: "deck-a1",
              parentDeckId: "deck-a",
              name: "French",
              presetId: seed.defaultPresetId,
            },
          },
        },
        {
          op: "d-b",
          cmd: {
            type: "deck.create" as const,
            payload: {
              id: "deck-b",
              parentDeckId: null,
              name: "Review Archive",
              presetId: seed.defaultPresetId,
            },
          },
        },
      ]) {
        const res = executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: cmd.op,
            collectionId: seed.collectionId,
            command: cmd.cmd,
          },
          { actorUserId: "user-1", now: t0 },
        );
        expect(res.ok).toBe(true);
      }

      // Note 1: Card 1 in deck-a1, Card 2 in deck-b (split across Decks)
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "n-split",
            collectionId: seed.collectionId,
            command: {
              type: "note.create",
              payload: {
                id: "note-split",
                noteTypeId: optRevNtId,
                fields: { Front: "Bonjour", Back: "Hello", "Add Reverse": "yes" },
                tags: [],
                cards: [
                  { id: "card-split-1", generationKey: tpl1, deckId: "deck-a1" },
                  { id: "card-split-2", generationKey: tpl2, deckId: "deck-b" },
                ],
              },
            },
          },
          { actorUserId: "user-1", now: t0 },
        ).ok,
      ).toBe(true);

      // Note 2: Both cards in deck-a1, then orphan Card 2 BEFORE trashing Deck A
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "n-sub",
            collectionId: seed.collectionId,
            command: {
              type: "note.create",
              payload: {
                id: "note-sub",
                noteTypeId: optRevNtId,
                fields: { Front: "Merci", Back: "Thank you", "Add Reverse": "yes" },
                tags: [],
                cards: [
                  { id: "card-sub-1", generationKey: tpl1, deckId: "deck-a1" },
                  { id: "card-sub-2", generationKey: tpl2, deckId: "deck-a1" },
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
            operationId: "n-sub-orphan",
            collectionId: seed.collectionId,
            command: {
              type: "note.update",
              payload: {
                id: "note-sub",
                fields: { Front: "Merci", Back: "Thank you", "Add Reverse": "" },
                confirmOrphanCards: true,
              },
            },
          },
          { actorUserId: "user-1", now: t0 + 1000 },
        ).ok,
      ).toBe(true);

      // Trash Deck A (contains deck-a1):
      // - note-split MUST stay active (card-split-2 survives in deck-b)
      // - note-sub MUST be trashed (its only active card was in deck-a1)
      // - card-sub-2 MUST keep trashReason = "orphan"
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "trash-deck-a",
            collectionId: seed.collectionId,
            command: { type: "deck.trash", payload: { id: "deck-a" } },
          },
          { actorUserId: "user-1", now: t0 + 2000 },
        ).ok,
      ).toBe(true);

      expect(
        conn.db.select().from(notes).where(eq(notes.id, "note-split")).get()?.trashedAt,
      ).toBeNull();
      expect(conn.db.select().from(notes).where(eq(notes.id, "note-sub")).get()?.trashedAt).toBe(
        t0 + 2000,
      );
      expect(
        conn.db.select().from(cards).where(eq(cards.id, "card-split-1")).get()?.trashReason,
      ).toBe("deck");
      expect(
        conn.db.select().from(cards).where(eq(cards.id, "card-split-2")).get()?.trashedAt,
      ).toBeNull();
      expect(
        conn.db.select().from(cards).where(eq(cards.id, "card-sub-1")).get()?.trashReason,
      ).toBe("deck");
      expect(
        conn.db.select().from(cards).where(eq(cards.id, "card-sub-2")).get()?.trashReason,
      ).toBe("orphan");

      // Attempting to restore note-sub while deck-a1 is still trashed requires targetDeckId
      const restoreNoTarget = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "restore-note-sub-no-target",
          collectionId: seed.collectionId,
          command: { type: "note.restore", payload: { id: "note-sub" } },
        },
        { actorUserId: "user-1", now: t0 + 3000 },
      );
      expect(restoreNoTarget.ok).toBe(false);
      if (!restoreNoTarget.ok) {
        expect(restoreNoTarget.code).toBe("INVARIANT_VIOLATION");
      }

      // Trash view reports needsTargetDeck = true for note-sub and card-split-1
      const trashView = getCollectionTrash(conn, seed.collectionId, { now: t0 + 3000 });
      expect(trashView).not.toBeNull();
      const noteSubTrash = trashView?.items.find((i) => i.kind === "note" && i.id === "note-sub");
      expect(noteSubTrash?.kind === "note" && noteSubTrash.needsTargetDeck).toBe(true);
      const cardSplitTrash = trashView?.items.find(
        (i) => i.kind === "card" && i.id === "card-split-1",
      );
      expect(cardSplitTrash?.kind === "card" && cardSplitTrash.needsTargetDeck).toBe(true);
      const orphanTrash = trashView?.items.find(
        (i) => i.kind === "orphaned_card" && i.id === "card-sub-2",
      );
      expect(orphanTrash).toBeDefined();

      // Restoring card-split-1 with active targetDeckId = deck-b succeeds and moves it to deck-b
      const restoreCardWithFallback = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "restore-card-fallback",
          collectionId: seed.collectionId,
          command: {
            type: "card.restore",
            payload: { id: "card-split-1", targetDeckId: "deck-b" },
          },
        },
        { actorUserId: "user-1", now: t0 + 3500 },
      );
      expect(restoreCardWithFallback.ok).toBe(true);
      const restoredSplit1 = conn.db.select().from(cards).where(eq(cards.id, "card-split-1")).get();
      expect(restoredSplit1?.trashedAt).toBeNull();
      expect(restoredSplit1?.deckId).toBe("deck-b");

      // Restoring Deck A restores deck-a, deck-a1, card-sub-1, and note-sub,
      // WITHOUT resurrecting already-orphaned card-sub-2!
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "restore-deck-a",
            collectionId: seed.collectionId,
            command: { type: "deck.restore", payload: { id: "deck-a" } },
          },
          { actorUserId: "user-1", now: t0 + 4000 },
        ).ok,
      ).toBe(true);

      expect(
        conn.db.select().from(decks).where(eq(decks.id, "deck-a1")).get()?.trashedAt,
      ).toBeNull();
      expect(
        conn.db.select().from(notes).where(eq(notes.id, "note-sub")).get()?.trashedAt,
      ).toBeNull();
      expect(
        conn.db.select().from(cards).where(eq(cards.id, "card-sub-1")).get()?.trashedAt,
      ).toBeNull();
      const stillOrphan = conn.db.select().from(cards).where(eq(cards.id, "card-sub-2")).get();
      expect(stillOrphan?.trashedAt).not.toBeNull();
      expect(stillOrphan?.trashReason).toBe("orphan");

      // Note Type delete guard: blocked while active OR trashed Notes reference it
      const deleteWhileActive = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "del-nt-active",
          collectionId: seed.collectionId,
          command: { type: "note_type.delete", payload: { id: optRevNtId } },
        },
        { actorUserId: "user-1", now: t0 + 5000 },
      );
      expect(deleteWhileActive.ok).toBe(false);
      if (!deleteWhileActive.ok) {
        expect(deleteWhileActive.code).toBe("INVARIANT_VIOLATION");
      }

      // Trash both notes — delete MUST STILL be blocked because trashed Notes reference the Note Type
      for (const noteId of ["note-split", "note-sub"]) {
        expect(
          executeCollectionCommand(
            conn,
            {
              schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
              operationId: `trash-${noteId}`,
              collectionId: seed.collectionId,
              command: { type: "note.trash", payload: { id: noteId } },
            },
            { actorUserId: "user-1", now: t0 + 5100 },
          ).ok,
        ).toBe(true);
      }

      const deleteWhileTrashed = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "del-nt-trashed",
          collectionId: seed.collectionId,
          command: { type: "note_type.delete", payload: { id: optRevNtId } },
        },
        { actorUserId: "user-1", now: t0 + 5200 },
      );
      expect(deleteWhileTrashed.ok).toBe(false);
      if (!deleteWhileTrashed.ok) {
        expect(deleteWhileTrashed.code).toBe("INVARIANT_VIOLATION");
      }

      // Permanently purge both trashed Notes -> now deleting the Note Type succeeds!
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "purge-nt-notes",
            collectionId: seed.collectionId,
            command: {
              type: "trash.purge_items",
              payload: { noteIds: ["note-split", "note-sub"] },
            },
          },
          { actorUserId: "user-1", now: t0 + 5300 },
        ).ok,
      ).toBe(true);

      const deleteAfterPurge = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "del-nt-clean",
          collectionId: seed.collectionId,
          command: { type: "note_type.delete", payload: { id: optRevNtId } },
        },
        { actorUserId: "user-1", now: t0 + 5400 },
      );
      expect(deleteAfterPurge.ok).toBe(true);
      expect(
        conn.db.select().from(noteTypes).where(eq(noteTypes.id, optRevNtId)).get(),
      ).toBeUndefined();
    } finally {
      conn.close();
    }
  });

  test("Deck trash keeps an already-trashed descendant's Trash time; restore and retention purge still follow the subtree", () => {
    const { conn, seed } = createTempDb();
    try {
      const t0 = 1_750_000_000_000;
      const run = (operationId: string, command: DomainCommand, now: number) => {
        const result = executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId,
            collectionId: seed.collectionId,
            command,
          },
          { actorUserId: "user-1", now },
        );
        if (!result.ok) throw new Error(`${operationId}: ${result.code}`);
        return result;
      };
      const trashedAt = (id: string) =>
        conn.db.select().from(decks).where(eq(decks.id, id)).get()?.trashedAt;
      const createDeck = (id: string, parentDeckId: string | null) =>
        run(
          `create-${id}`,
          {
            type: "deck.create",
            payload: { id, parentDeckId, name: id, presetId: seed.defaultPresetId },
          },
          t0,
        );
      createDeck("deck-parent", null);
      createDeck("deck-child", "deck-parent");

      run("trash-child", { type: "deck.trash", payload: { id: "deck-child" } }, t0 + 1000);
      const trashParent = run(
        "trash-parent",
        { type: "deck.trash", payload: { id: "deck-parent" } },
        t0 + 2000,
      );

      expect(trashParent.receipt.entityIds).toEqual(["deck-parent"]);
      expect(trashedAt("deck-child")).toBe(t0 + 1000);
      expect(trashedAt("deck-parent")).toBe(t0 + 2000);
      const trashView = getCollectionTrash(conn, seed.collectionId, { now: t0 + 3000 });
      const child = trashView?.items.find(
        (item) => item.kind === "deck" && item.id === "deck-child",
      );
      expect(child?.kind === "deck" && child.parentIsTrashed).toBe(true);

      // Restoring the parent still brings the whole subtree back.
      run("restore-parent", { type: "deck.restore", payload: { id: "deck-parent" } }, t0 + 3000);
      expect(trashedAt("deck-parent")).toBeNull();
      expect(trashedAt("deck-child")).toBeNull();

      // Each Deck is purged once its own retention window passes.
      run("trash-child-2", { type: "deck.trash", payload: { id: "deck-child" } }, t0 + 4000);
      run("trash-parent-2", { type: "deck.trash", payload: { id: "deck-parent" } }, t0 + 5000);
      run("empty", { type: "trash.empty", payload: { olderThanOrEqualTo: t0 + 4000 } }, t0 + 6000);
      expect(conn.db.select().from(decks).where(eq(decks.id, "deck-child")).get()).toBeUndefined();
      expect(trashedAt("deck-parent")).toBe(t0 + 5000);
    } finally {
      conn.close();
    }
  });

  test("permanently purges trashed Notes/Cards/Decks (including deck_override_id) while preserving every Review and Attempt row (ADR-0004)", () => {
    const { conn, seed } = createTempDb();
    try {
      const t0 = 1_750_000_000_000;
      const basicNtId = seed.standardNoteTypeIds.basic;
      const basicOverview = getCollectionOverview(conn, seed.collectionId, { now: t0 });
      const basicTpl = basicOverview?.noteTypes.find((nt) => nt.id === basicNtId)?.cardTemplates[0];
      expect(basicTpl).toBeDefined();

      // Create nested Decks: Parent -> Child
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "d-parent",
            collectionId: seed.collectionId,
            command: {
              type: "deck.create",
              payload: {
                id: "deck-parent",
                parentDeckId: null,
                name: "Parent",
                presetId: seed.defaultPresetId,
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
            operationId: "d-child",
            collectionId: seed.collectionId,
            command: {
              type: "deck.create",
              payload: {
                id: "deck-child",
                parentDeckId: "deck-parent",
                name: "Child",
                presetId: seed.defaultPresetId,
              },
            },
          },
          { actorUserId: "user-1", now: t0 },
        ).ok,
      ).toBe(true);

      // Point a template's deckOverrideId at deck-child to verify FK clearing on permanent purge
      conn.db
        .update(cardTemplates)
        .set({ deckOverrideId: "deck-child" })
        .where(eq(cardTemplates.id, basicTpl?.id ?? ""))
        .run();

      // Create Note + Card in deck-child
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "n-rev",
            collectionId: seed.collectionId,
            command: {
              type: "note.create",
              payload: {
                id: "note-rev",
                noteTypeId: basicNtId,
                fields: { Front: "2+2", Back: "4" },
                tags: ["math"],
                cards: [
                  { id: "card-rev", generationKey: basicTpl?.id ?? "", deckId: "deck-child" },
                ],
              },
            },
          },
          { actorUserId: "user-1", now: t0 },
        ).ok,
      ).toBe(true);

      // Record Attempt + Review on card-rev
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "att-1",
            collectionId: seed.collectionId,
            command: {
              type: "attempt.create",
              payload: {
                id: "attempt-1",
                cardId: "card-rev",
                seed: "seed-1",
                submittedAnswer: "4",
                gradingResult: { passed: true, expected: "4", submitted: "4" },
                createdAt: t0 + 500,
              },
            },
          },
          { actorUserId: "user-1", now: t0 + 500 },
        ).ok,
      ).toBe(true);

      const initialSched = createInitialSchedulingState(0);
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "rev-1",
            collectionId: seed.collectionId,
            command: {
              type: "review.record",
              payload: {
                id: "review-1",
                cardId: "card-rev",
                attemptId: "attempt-1",
                reviewedAt: t0 + 1000,
                studyDay: "2025-06-15",
                kind: "learn",
                rating: 3,
                durationMs: 1800,
                cardStateBefore: "new",
                scheduledDaysBefore: null,
                elapsedDays: 0,
                stateBefore: {
                  scheduling: initialSched,
                  buriedSiblingIds: [],
                  addedLeechTag: false,
                },
                nextScheduling: { ...initialSched, state: "learning", reps: 1 },
              },
            },
          },
          { actorUserId: "user-1", now: t0 + 1000 },
        ).ok,
      ).toBe(true);

      // Refuses purging active Deck
      const purgeActive = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "purge-active-deck",
          collectionId: seed.collectionId,
          command: { type: "trash.purge_items", payload: { deckIds: ["deck-parent"] } },
        },
        { actorUserId: "user-1", now: t0 + 1500 },
      );
      expect(purgeActive.ok).toBe(false);

      // Trash deck-parent (cascades trash to deck-child, card-rev, and note-rev)
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "trash-parent",
            collectionId: seed.collectionId,
            command: { type: "deck.trash", payload: { id: "deck-parent" } },
          },
          { actorUserId: "user-1", now: t0 + 2000 },
        ).ok,
      ).toBe(true);

      // Permanently purge deck-parent -> deletes decks, cards, empty trashed note, clears template override,
      // AND preserves attempt-1 and review-1 with cardId = NULL!
      const purgeRes = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "purge-parent",
          collectionId: seed.collectionId,
          command: { type: "trash.purge_items", payload: { deckIds: ["deck-parent"] } },
        },
        { actorUserId: "user-1", now: t0 + 3000 },
      );
      expect(purgeRes.ok).toBe(true);

      expect(conn.db.select().from(decks).where(eq(decks.id, "deck-parent")).get()).toBeUndefined();
      expect(conn.db.select().from(decks).where(eq(decks.id, "deck-child")).get()).toBeUndefined();
      expect(conn.db.select().from(cards).where(eq(cards.id, "card-rev")).get()).toBeUndefined();
      expect(conn.db.select().from(notes).where(eq(notes.id, "note-rev")).get()).toBeUndefined();
      expect(
        conn.db
          .select()
          .from(cardTemplates)
          .where(eq(cardTemplates.id, basicTpl?.id ?? ""))
          .get()?.deckOverrideId,
      ).toBeNull();

      const keptAttempt = conn.db.select().from(attempts).where(eq(attempts.id, "attempt-1")).get();
      const keptReview = conn.db.select().from(reviews).where(eq(reviews.id, "review-1")).get();
      expect(keptAttempt).toBeDefined();
      expect(keptAttempt?.cardId).toBeNull();
      expect(keptAttempt?.submittedAnswer).toBe("4");
      expect(keptReview).toBeDefined();
      expect(keptReview?.cardId).toBeNull();
      expect(keptReview?.attemptId).toBe("attempt-1");
      expect(keptReview?.rating).toBe(3);
    } finally {
      conn.close();
    }
  });

  test("persists and updates Collection cleanup preferences with spec defaults", () => {
    const { conn, seed } = createTempDb();
    try {
      const initial = getCollectionByUserId(conn, "user-1");
      expect(initial?.trashRetentionDays).toBe(DEFAULT_TRASH_RETENTION_DAYS);
      expect(initial?.unusedMediaCleanupEnabled).toBe(DEFAULT_UNUSED_MEDIA_CLEANUP_ENABLED);
      expect(initial?.unusedMediaCleanupHour).toBe(DEFAULT_UNUSED_MEDIA_CLEANUP_HOUR);
      expect(initial?.unusedMediaGraceHours).toBe(DEFAULT_UNUSED_MEDIA_GRACE_HOURS);

      const updateRes = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "update-cleanup-prefs",
          collectionId: seed.collectionId,
          command: {
            type: "collection.update_preferences",
            payload: {
              trashRetentionDays: 14,
              unusedMediaCleanupEnabled: false,
              unusedMediaCleanupHour: 2,
              unusedMediaGraceHours: 48,
            },
          },
        },
        { actorUserId: "user-1" },
      );
      expect(updateRes.ok).toBe(true);

      const updated = getCollectionByUserId(conn, "user-1");
      expect(updated?.trashRetentionDays).toBe(14);
      expect(updated?.unusedMediaCleanupEnabled).toBe(false);
      expect(updated?.unusedMediaCleanupHour).toBe(2);
      expect(updated?.unusedMediaGraceHours).toBe(48);
    } finally {
      conn.close();
    }
  });
});
