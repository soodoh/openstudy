import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createInitialSchedulingState,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  type NoteType,
  type SchedulingState,
} from "@openstudy/domain";
import { eq } from "drizzle-orm";
import { applyCardReconciliation, planCollectionNoteCards } from "./card-reconciliation";
import type { OpenStudyDatabase } from "./client";
import { getNoteTypeById } from "./collection-queries";
import { type CommandExecutionContext, CommandExecutionError } from "./commands/shared";
import {
  cards,
  decks,
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  migrateDatabase,
  openDatabase,
  user,
} from "./index";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-db-card-reconcile-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function setupCollection() {
  const conn = openDatabase({ dataDir: createTempDir() });
  migrateDatabase(conn);
  const now = Date.UTC(2026, 6, 15, 12, 0, 0);
  conn.db
    .insert(user)
    .values({
      id: "usr-1",
      name: "Alice",
      email: "alice@openstudy.test",
      emailVerified: true,
      role: "user",
      createdAt: new Date(now),
      updatedAt: new Date(now),
    })
    .run();
  const seed = ensureUserCollectionSeeded(conn, "usr-1", { timezone: "UTC", now });
  return { conn, seed, now };
}

function createCommandContext(
  connection: OpenStudyDatabase,
  collectionId: string,
  now: number,
  onReplicaChange?: () => void,
): CommandExecutionContext {
  return {
    connection,
    collectionId,
    now,
    baseRevision: null,
    currentRevision: 0,
    recordReviewOutcome: () => {},
    recordReplicaChanges: () => {
      onReplicaChange?.();
    },
  };
}

describe("card-reconciliation SQLite adapter", () => {
  test("batches orphan trashing, orphan reactivation with preserved FSRS state and template override fallback, and new Card creation with sequential newPosition and return ordering", () => {
    const { conn, seed, now } = setupCollection();
    try {
      const reversedNt = getNoteTypeById(
        conn,
        seed.collectionId,
        seed.standardNoteTypeIds.basic_reversed,
      );
      const clozeNt = getNoteTypeById(conn, seed.collectionId, seed.builtInNoteTypeIds.cloze);
      const [tpl1, tpl2] = reversedNt?.cardTemplates ?? [];
      if (!reversedNt || !clozeNt || !tpl1 || !tpl2) {
        throw new Error("Expected seeded Basic Reversed & Cloze Note Types");
      }

      // Create two custom Decks: one to be trashed (previous Home Deck), one as template override
      for (const id of ["deck-old", "deck-override"]) {
        expect(
          executeCollectionCommand(conn, {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: `op-${id}`,
            collectionId: seed.collectionId,
            command: {
              type: "deck.create",
              payload: { id, parentDeckId: null, name: id, presetId: seed.defaultPresetId },
            },
          }).ok,
        ).toBe(true);
      }

      // Assign deck-override to Basic Reversed's second template
      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-nt-override",
          collectionId: seed.collectionId,
          command: {
            type: "note_type.update",
            payload: {
              id: reversedNt.id,
              cardTemplates: [
                { ...tpl1, deckOverrideId: null },
                { ...tpl2, deckOverrideId: "deck-override" },
              ],
            },
          },
        }).ok,
      ).toBe(true);
      const updatedReversedNt = getNoteTypeById(conn, seed.collectionId, reversedNt.id);
      if (!updatedReversedNt) throw new Error("Expected updated Basic Reversed Note Type");

      const matureScheduling: SchedulingState = {
        ...createInitialSchedulingState(4),
        state: "review",
        dueDay: "2026-08-01",
        stability: 18.5,
        difficulty: 4.2,
        reps: 9,
        lapses: 1,
        scheduledDays: 14,
        lastReviewAt: now - 5 * 86_400_000,
        lastReviewStudyDay: "2026-07-10",
      };

      // Note 1 (Basic Reversed): card-r1 active, card-r2 previously orphaned in deck-old (now trashed)
      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-note-rev",
          collectionId: seed.collectionId,
          command: {
            type: "note.create",
            payload: {
              id: "note-rev",
              noteTypeId: updatedReversedNt.id,
              fields: { Front: "Water", Back: "H2O" },
              tags: [],
              cards: [
                {
                  id: "card-r1",
                  generationKey: tpl1.id,
                  deckId: seed.defaultDeckId,
                  scheduling: createInitialSchedulingState(3),
                },
                {
                  id: "card-r2",
                  generationKey: tpl2.id,
                  deckId: "deck-old",
                  scheduling: matureScheduling,
                },
              ],
            },
          },
        }).ok,
      ).toBe(true);
      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-orphan-r2",
          collectionId: seed.collectionId,
          command: {
            type: "note.update",
            payload: {
              id: "note-rev",
              fields: { Front: "Water", Back: "" },
              confirmOrphanCards: true,
            },
          },
        }).ok,
      ).toBe(true);
      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-trash-old-deck",
          collectionId: seed.collectionId,
          command: { type: "deck.trash", payload: { id: "deck-old" } },
        }).ok,
      ).toBe(true);

      // Note 2 (Cloze): card-c1 active (will stay), card-c2 active (will orphan), c3 & c4 will be created
      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-note-cloze",
          collectionId: seed.collectionId,
          command: {
            type: "note.create",
            payload: {
              id: "note-cloze",
              noteTypeId: clozeNt.id,
              fields: { Text: "{{c1::A}} and {{c2::B}}", "Back Extra": "" },
              tags: [],
              cards: [
                {
                  id: "card-c1",
                  generationKey: "c1",
                  deckId: seed.defaultDeckId,
                  scheduling: createInitialSchedulingState(5),
                },
                {
                  id: "card-c2",
                  generationKey: "c2",
                  deckId: seed.defaultDeckId,
                  scheduling: createInitialSchedulingState(6),
                },
              ],
            },
          },
        }).ok,
      ).toBe(true);

      const plan = planCollectionNoteCards({ connection: conn, collectionId: seed.collectionId }, [
        {
          noteId: "note-rev",
          noteType: updatedReversedNt,
          fields: { Front: "Water", Back: "H2O" },
          noteActive: true,
        },
        {
          noteId: "note-cloze",
          noteType: clozeNt,
          fields: { Text: "{{c1::A}} and {{c3::C}} and {{c4::D}}", "Back Extra": "" },
          noteActive: true,
        },
      ]);

      expect(plan.activeDecks).not.toBeNull();
      expect(plan.orphans.map((o) => o.cardId)).toEqual(["card-c2"]);
      expect(plan.restores).toEqual([{ cardId: "card-r2", deckId: "deck-override" }]);
      expect(plan.creates.map((c) => c.generationKey)).toEqual(["c3", "c4"]);
      expect(plan.orphanConfirmation?.affectedCount).toBe(1);

      let parentWritten = false;
      let replicaCalled = false;
      const ctx = createCommandContext(conn, seed.collectionId, now + 1000, () => {
        replicaCalled = true;
      });

      const touched = applyCardReconciliation(ctx, plan, {
        confirmOrphanCards: true,
        actionLabel: "Applying batch",
        writeParents: () => {
          parentWritten = true;
        },
      });

      expect(parentWritten).toBe(true);
      expect(replicaCalled).toBe(false);
      expect(touched).toHaveLength(4);
      expect(touched[0]).toBe("card-c2");
      expect(touched[1]).toBe("card-r2");

      const orphaned = conn.db.select().from(cards).where(eq(cards.id, "card-c2")).get();
      expect(orphaned?.trashedAt).toBe(now + 1000);
      expect(orphaned?.trashReason).toBe("orphan");

      const restored = conn.db.select().from(cards).where(eq(cards.id, "card-r2")).get();
      expect(restored?.trashedAt).toBeNull();
      expect(restored?.trashReason).toBeNull();
      expect(restored?.deckId).toBe("deck-override");
      expect(restored?.state).toBe("review");
      expect(restored?.stability).toBe(18.5);
      expect(restored?.difficulty).toBe(4.2);
      expect(restored?.reps).toBe(9);
      expect(restored?.dueDay).toBe("2026-08-01");

      const createdFirst = conn.db
        .select()
        .from(cards)
        .where(eq(cards.id, touched[2] ?? ""))
        .get();
      const createdSecond = conn.db
        .select()
        .from(cards)
        .where(eq(cards.id, touched[3] ?? ""))
        .get();
      expect(createdFirst?.generationKey).toBe("c3");
      expect(createdFirst?.newPosition).toBe(7);
      expect(createdSecond?.generationKey).toBe("c4");
      expect(createdSecond?.newPosition).toBe(8);
    } finally {
      conn.close();
    }
  });

  test("enforces ADR-0005 ORPHAN_CONFIRMATION_REQUIRED before writeParents and preserves removed template names via orphanLabelNoteType", () => {
    const { conn, seed, now } = setupCollection();
    try {
      const reversedNt = getNoteTypeById(
        conn,
        seed.collectionId,
        seed.standardNoteTypeIds.basic_reversed,
      );
      const [tpl1, tpl2] = reversedNt?.cardTemplates ?? [];
      if (!reversedNt || !tpl1 || !tpl2) {
        throw new Error("Expected Basic Reversed templates");
      }

      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-note-gate",
          collectionId: seed.collectionId,
          command: {
            type: "note.create",
            payload: {
              id: "note-gate",
              noteTypeId: reversedNt.id,
              fields: { Front: "Sun", Back: "Sol" },
              tags: [],
              cards: [
                { id: "card-g1", generationKey: tpl1.id, deckId: seed.defaultDeckId },
                { id: "card-g2", generationKey: tpl2.id, deckId: seed.defaultDeckId },
              ],
            },
          },
        }).ok,
      ).toBe(true);

      // Simulate removing tpl2 from the Note Type while supplying previousNoteType for labels
      const updatedNt: NoteType = {
        ...reversedNt,
        cardTemplates: [tpl1],
      };

      const plan = planCollectionNoteCards({ connection: conn, collectionId: seed.collectionId }, [
        {
          noteId: "note-gate",
          noteType: updatedNt,
          fields: { Front: "Sun", Back: "Sol" },
          noteActive: true,
          orphanLabelNoteType: reversedNt,
        },
      ]);

      expect(plan.orphans).toEqual([
        {
          cardId: "card-g2",
          noteId: "note-gate",
          generationKey: tpl2.id,
          templateName: tpl2.name,
          deckId: seed.defaultDeckId,
        },
      ]);
      expect(plan.orphanConfirmation).toEqual({
        kind: "orphan_cards_confirmation_required",
        affectedCount: 1,
        affectedCards: plan.orphans,
      });

      let writeParentsCalled = false;
      const ctx = createCommandContext(conn, seed.collectionId, now + 1000);
      let thrown: unknown;
      try {
        applyCardReconciliation(ctx, plan, {
          confirmOrphanCards: false,
          actionLabel: "Saving this Note Type",
          writeParents: () => {
            writeParentsCalled = true;
          },
        });
      } catch (err) {
        thrown = err;
      }

      expect(writeParentsCalled).toBe(false);
      expect(thrown).toBeInstanceOf(CommandExecutionError);
      if (thrown instanceof CommandExecutionError) {
        expect(thrown.code).toBe("ORPHAN_CONFIRMATION_REQUIRED");
        expect(thrown.message).toBe(
          "Saving this Note Type will move 1 Orphaned Card to Trash. Confirm to proceed.",
        );
        expect(thrown.impact?.affectedCards[0]?.templateName).toBe(tpl2.name);
      }

      // DB row must remain untouched
      const cardRow = conn.db.select().from(cards).where(eq(cards.id, "card-g2")).get();
      expect(cardRow?.trashedAt).toBeNull();
      expect(cardRow?.trashReason).toBeNull();
    } finally {
      conn.close();
    }
  });

  test("honors createCards overrides, rejects inactive override Deck or colliding Card ID, and applies createOnly + restrictCreateToOverrides", () => {
    const { conn, seed, now } = setupCollection();
    try {
      const clozeNt = getNoteTypeById(conn, seed.collectionId, seed.builtInNoteTypeIds.cloze);
      if (!clozeNt) throw new Error("Expected Cloze Note Type");

      for (const id of ["deck-custom", "deck-trashed"]) {
        expect(
          executeCollectionCommand(conn, {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: `op-${id}`,
            collectionId: seed.collectionId,
            command: {
              type: "deck.create",
              payload: { id, parentDeckId: null, name: id, presetId: seed.defaultPresetId },
            },
          }).ok,
        ).toBe(true);
      }
      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-trash-deck",
          collectionId: seed.collectionId,
          command: { type: "deck.trash", payload: { id: "deck-trashed" } },
        }).ok,
      ).toBe(true);

      // Start with c1 (active, pos 10) and c2 (previously orphaned)
      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-note-override",
          collectionId: seed.collectionId,
          command: {
            type: "note.create",
            payload: {
              id: "note-ov",
              noteTypeId: clozeNt.id,
              fields: { Text: "{{c1::One}} {{c2::Two}}", "Back Extra": "" },
              tags: [],
              cards: [
                {
                  id: "card-c1",
                  generationKey: "c1",
                  deckId: seed.defaultDeckId,
                  scheduling: createInitialSchedulingState(10),
                },
                {
                  id: "card-c2",
                  generationKey: "c2",
                  deckId: seed.defaultDeckId,
                  scheduling: createInitialSchedulingState(11),
                },
              ],
            },
          },
        }).ok,
      ).toBe(true);
      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-orphan-c2",
          collectionId: seed.collectionId,
          command: {
            type: "note.update",
            payload: {
              id: "note-ov",
              fields: { Text: "{{c1::One}}", "Back Extra": "" },
              confirmOrphanCards: true,
            },
          },
        }).ok,
      ).toBe(true);

      const ctx = createCommandContext(conn, seed.collectionId, now + 2000);

      // 1. Inactive override Home Deck throws ENTITY_NOT_FOUND
      const badDeckPlan = planCollectionNoteCards(ctx, [
        {
          noteId: "note-ov",
          noteType: clozeNt,
          fields: { Text: "{{c1::One}} {{c3::Three}}", "Back Extra": "" },
          noteActive: true,
          createCards: [{ id: "card-c3-bad", generationKey: "c3", deckId: "deck-trashed" }],
        },
      ]);
      expect(() =>
        applyCardReconciliation(ctx, badDeckPlan, { actionLabel: "Saving this Note" }),
      ).toThrow('Active Home Deck "deck-trashed" not found in Collection.');
      try {
        applyCardReconciliation(ctx, badDeckPlan, { actionLabel: "Saving this Note" });
      } catch (err) {
        expect((err as CommandExecutionError).code).toBe("ENTITY_NOT_FOUND");
      }

      // 2. Colliding Card ID throws ENTITY_ALREADY_EXISTS
      const collidingIdPlan = planCollectionNoteCards(ctx, [
        {
          noteId: "note-ov",
          noteType: clozeNt,
          fields: { Text: "{{c1::One}} {{c3::Three}}", "Back Extra": "" },
          noteActive: true,
          createCards: [{ id: "card-c1", generationKey: "c3", deckId: "deck-custom" }],
        },
      ]);
      try {
        applyCardReconciliation(ctx, collidingIdPlan, { actionLabel: "Saving this Note" });
        throw new Error("Expected ENTITY_ALREADY_EXISTS");
      } catch (err) {
        expect(err).toBeInstanceOf(CommandExecutionError);
        expect((err as CommandExecutionError).code).toBe("ENTITY_ALREADY_EXISTS");
      }

      // 3. createOnly + restrictCreateToOverrides skips orphans (c1 removed) and restores (c2 back),
      //    only creates c3 (present in overrides) and skips c4 (absent from overrides),
      //    and custom scheduling does not advance nextNewCardPosition for subsequent non-override creates.
      const customScheduling: SchedulingState = {
        ...createInitialSchedulingState(99),
        state: "review",
        dueDay: "2026-09-01",
        stability: 22,
        difficulty: 5,
        reps: 6,
      };
      const importPlan = planCollectionNoteCards(ctx, [
        {
          noteId: "note-ov",
          noteType: clozeNt,
          fields: { Text: "{{c2::Two}} {{c3::Three}} {{c4::Four}}", "Back Extra": "" },
          noteActive: true,
          createOnly: true,
          restrictCreateToOverrides: true,
          createCards: [
            {
              id: "card-c3-imported",
              generationKey: "c3",
              deckId: "deck-custom",
              scheduling: customScheduling,
            },
          ],
        },
      ]);
      expect(importPlan.orphans).toEqual([]);
      expect(importPlan.restores).toEqual([]);
      expect(importPlan.creates.map((c) => c.generationKey)).toEqual(["c3"]);

      const importedIds = applyCardReconciliation(ctx, importPlan, {
        actionLabel: "Saving this Note",
      });
      expect(importedIds).toEqual(["card-c3-imported"]);

      // c1 remained active, c2 remained orphaned, c4 was not created
      expect(
        conn.db.select().from(cards).where(eq(cards.id, "card-c1")).get()?.trashedAt,
      ).toBeNull();
      expect(conn.db.select().from(cards).where(eq(cards.id, "card-c2")).get()?.trashReason).toBe(
        "orphan",
      );
      const importedCard = conn.db
        .select()
        .from(cards)
        .where(eq(cards.id, "card-c3-imported"))
        .get();
      expect(importedCard?.deckId).toBe("deck-custom");
      expect(importedCard?.newPosition).toBe(99);
      expect(importedCard?.stability).toBe(22);

      // 4. Mix custom scheduling override (c4) + auto-allocated card (c5):
      //    c4's custom scheduling must NOT advance nextPosition (max existing newPosition is 99 -> c5 gets 100, not 101)
      const mixedPlan = planCollectionNoteCards(ctx, [
        {
          noteId: "note-ov",
          noteType: clozeNt,
          fields: { Text: "{{c1::One}} {{c3::Three}} {{c4::Four}} {{c5::Five}}", "Back Extra": "" },
          noteActive: true,
          createCards: [
            {
              id: "card-c4-custom",
              generationKey: "c4",
              deckId: "deck-custom",
              scheduling: { ...createInitialSchedulingState(2), state: "review", reps: 3 },
            },
          ],
        },
      ]);
      const mixedIds = applyCardReconciliation(ctx, mixedPlan, {
        actionLabel: "Saving this Note",
      });
      expect(mixedIds).toHaveLength(2);
      expect(mixedIds[0]).toBe("card-c4-custom");
      const c4Row = conn.db.select().from(cards).where(eq(cards.id, "card-c4-custom")).get();
      const c5Row = conn.db
        .select()
        .from(cards)
        .where(eq(cards.id, mixedIds[1] ?? ""))
        .get();
      expect(c4Row?.newPosition).toBe(2);
      expect(c4Row?.deckId).toBe("deck-custom");
      expect(c5Row?.generationKey).toBe("c5");
      expect(c5Row?.newPosition).toBe(100);
    } finally {
      conn.close();
    }
  });

  test("returns empty plan with activeDecks null for programmable Note Types and throws INVARIANT_VIOLATION when no active Home Deck exists on restore/create", () => {
    const { conn, seed, now } = setupCollection();
    try {
      const basicNt = getNoteTypeById(conn, seed.collectionId, seed.standardNoteTypeIds.basic);
      const clozeNt = getNoteTypeById(conn, seed.collectionId, seed.builtInNoteTypeIds.cloze);
      if (!basicNt || !clozeNt) throw new Error("Expected seeded Note Types");

      // 1. Programmable Note Type -> empty plan, activeDecks === null
      const programmableNt: NoteType = {
        ...basicNt,
        id: "nt-prog",
        kind: "programmable",
      };
      const progPlan = planCollectionNoteCards(
        { connection: conn, collectionId: seed.collectionId },
        [
          {
            noteId: "note-prog",
            noteType: programmableNt,
            fields: { Front: "X", Back: "Y" },
            noteActive: true,
          },
        ],
      );
      expect(progPlan).toEqual({
        activeDecks: null,
        orphans: [],
        restores: [],
        creates: [],
        orphanConfirmation: null,
      });

      // 2. Missing active Home Deck throws INVARIANT_VIOLATION on restore and on create
      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-note-nodeck",
          collectionId: seed.collectionId,
          command: {
            type: "note.create",
            payload: {
              id: "note-nodeck",
              noteTypeId: clozeNt.id,
              fields: { Text: "{{c1::One}} {{c2::Two}}", "Back Extra": "" },
              tags: [],
              cards: [
                { id: "card-nd-1", generationKey: "c1", deckId: seed.defaultDeckId },
                { id: "card-nd-2", generationKey: "c2", deckId: seed.defaultDeckId },
              ],
            },
          },
        }).ok,
      ).toBe(true);
      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-orphan-nd-2",
          collectionId: seed.collectionId,
          command: {
            type: "note.update",
            payload: {
              id: "note-nodeck",
              fields: { Text: "{{c1::One}}", "Back Extra": "" },
              confirmOrphanCards: true,
            },
          },
        }).ok,
      ).toBe(true);

      // Trash all Decks directly in SQLite so Collection has zero active Decks
      conn.db
        .update(decks)
        .set({ trashedAt: now })
        .where(eq(decks.collectionId, seed.collectionId))
        .run();

      const ctx = createCommandContext(conn, seed.collectionId, now + 1000);

      // Restore fails with INVARIANT_VIOLATION
      const restorePlan = planCollectionNoteCards(ctx, [
        {
          noteId: "note-nodeck",
          noteType: clozeNt,
          fields: { Text: "{{c1::One}} {{c2::Two}}", "Back Extra": "" },
          noteActive: true,
        },
      ]);
      expect(restorePlan.restores).toEqual([{ cardId: "card-nd-2", deckId: null }]);
      try {
        applyCardReconciliation(ctx, restorePlan, { actionLabel: "Saving this Note" });
        throw new Error("Expected INVARIANT_VIOLATION on restore");
      } catch (err) {
        expect(err).toBeInstanceOf(CommandExecutionError);
        expect((err as CommandExecutionError).code).toBe("INVARIANT_VIOLATION");
      }

      // Create fails with INVARIANT_VIOLATION
      const createPlan = planCollectionNoteCards(ctx, [
        {
          noteId: "note-nodeck",
          noteType: clozeNt,
          fields: { Text: "{{c1::One}} {{c3::Three}}", "Back Extra": "" },
          noteActive: true,
        },
      ]);
      expect(createPlan.creates).toEqual([
        { noteId: "note-nodeck", generationKey: "c3", deckId: null },
      ]);
      try {
        applyCardReconciliation(ctx, createPlan, { actionLabel: "Saving this Note" });
        throw new Error("Expected INVARIANT_VIOLATION on create");
      } catch (err) {
        expect(err).toBeInstanceOf(CommandExecutionError);
        expect((err as CommandExecutionError).code).toBe("INVARIANT_VIOLATION");
      }
    } finally {
      conn.close();
    }
  });
});
