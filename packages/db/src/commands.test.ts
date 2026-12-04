import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createInitialSchedulingState,
  DEFAULT_DECK_PRESET_CONFIG,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  type DomainCommandEnvelope,
} from "@openstudy/domain";
import { and, eq } from "drizzle-orm";
import {
  attempts,
  cards,
  cardTemplates,
  collections,
  commandReceipts,
  deckPresets,
  decks,
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  migrateDatabase,
  notes,
  noteTags,
  openDatabase,
  reviews,
  tags,
  user,
} from "./index";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-db-cmd-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function setupSeededUser(conn: ReturnType<typeof openDatabase>, id: string, email: string) {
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
  return ensureUserCollectionSeeded(conn, id);
}

describe("@openstudy/db idempotent domain command seam", () => {
  test("executes commands idempotently by operationId, rejects payload mismatch, and rejects stale baseRevision", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    try {
      migrateDatabase(conn);
      const seed = setupSeededUser(conn, "usr-1", "alice@example.com");

      const createDeckCmd: DomainCommandEnvelope = {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-create-jp",
        collectionId: seed.collectionId,
        baseRevision: 0,
        command: {
          type: "deck.create",
          payload: {
            id: "deck-jp",
            parentDeckId: null,
            name: "Japanese",
            presetId: seed.defaultPresetId,
          },
        },
      };

      const first = executeCollectionCommand(conn, createDeckCmd, { actorUserId: "usr-1" });
      expect(first.ok).toBe(true);
      if (!first.ok) throw new Error(first.message);
      expect(first.receipt.replayed).toBe(false);
      expect(first.receipt.resultingRevision).toBe(1);
      expect(first.receipt.entityIds).toEqual(["deck-jp"]);

      // Retry exact same operationId (even with now-behind baseRevision: 0) -> returns recorded receipt!
      const retry = executeCollectionCommand(conn, createDeckCmd, { actorUserId: "usr-1" });
      expect(retry.ok).toBe(true);
      if (!retry.ok) throw new Error(retry.message);
      expect(retry.receipt.replayed).toBe(true);
      expect(retry.receipt.resultingRevision).toBe(1);
      expect(retry.receipt.appliedAt).toBe(first.receipt.appliedAt);

      // No duplicate deck or receipt rows created
      expect(
        conn.db.select().from(decks).where(eq(decks.collectionId, seed.collectionId)).all(),
      ).toHaveLength(2);
      expect(
        conn.db
          .select()
          .from(commandReceipts)
          .where(eq(commandReceipts.collectionId, seed.collectionId))
          .all(),
      ).toHaveLength(1);

      // Reusing same operationId with a DIFFERENT payload rejects cleanly
      const conflict = executeCollectionCommand(
        conn,
        {
          ...createDeckCmd,
          command: {
            type: "deck.create",
            payload: {
              id: "deck-jp",
              parentDeckId: null,
              name: "Korean",
              presetId: seed.defaultPresetId,
            },
          },
        },
        { actorUserId: "usr-1" },
      );
      expect(conflict.ok).toBe(false);
      if (!conflict.ok) {
        expect(conflict.code).toBe("IDEMPOTENCY_CONFLICT");
        expect(conflict.currentRevision).toBe(1);
      }

      // New operationId with stale baseRevision: 0 rejects cleanly
      const stale = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-create-es",
          collectionId: seed.collectionId,
          baseRevision: 0,
          command: {
            type: "deck.create",
            payload: {
              id: "deck-es",
              parentDeckId: null,
              name: "Spanish",
              presetId: seed.defaultPresetId,
            },
          },
        },
        { actorUserId: "usr-1" },
      );
      expect(stale.ok).toBe(false);
      if (!stale.ok) {
        expect(stale.code).toBe("STALE_BASE_REVISION");
        expect(stale.currentRevision).toBe(1);
      }

      // Revision unchanged after rejected commands
      const col = conn.db
        .select()
        .from(collections)
        .where(eq(collections.id, seed.collectionId))
        .get();
      expect(col?.revision).toBe(1);
    } finally {
      conn.close();
    }
  });

  test("blocks cross-User command execution and cross-Collection entity references", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    try {
      migrateDatabase(conn);
      const seedA = setupSeededUser(conn, "usr-a", "a@example.com");
      const seedB = setupSeededUser(conn, "usr-b", "b@example.com");

      // User B cannot execute against User A's Collection
      const forbidden = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-cross-user",
          collectionId: seedA.collectionId,
          command: {
            type: "collection.update_preferences",
            payload: { timezone: "Asia/Tokyo" },
          },
        },
        { actorUserId: "usr-b" },
      );
      expect(forbidden.ok).toBe(false);
      if (!forbidden.ok) {
        expect(forbidden.code).toBe("FORBIDDEN");
      }

      // User A cannot create a Deck using User B's DeckPreset
      const crossRef = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-cross-preset",
          collectionId: seedA.collectionId,
          command: {
            type: "deck.create",
            payload: {
              id: "deck-bad",
              parentDeckId: null,
              name: "Bad",
              presetId: seedB.defaultPresetId,
            },
          },
        },
        { actorUserId: "usr-a" },
      );
      expect(crossRef.ok).toBe(false);
      if (!crossRef.ok) {
        expect(crossRef.code).toBe("ENTITY_NOT_FOUND");
      }

      // Collection A revision remained 0 and no receipt was recorded
      const colA = conn.db
        .select()
        .from(collections)
        .where(eq(collections.id, seedA.collectionId))
        .get();
      expect(colA?.revision).toBe(0);
      expect(conn.db.select().from(commandReceipts).all()).toHaveLength(0);
    } finally {
      conn.close();
    }
  });

  test("handles deck tree moves (with cycle rejection), preset deletion reassignment, and preferences", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    try {
      migrateDatabase(conn);
      const seed = setupSeededUser(conn, "usr-1", "alice@example.com");

      // Update Collection preferences
      const prefRes = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-pref",
        collectionId: seed.collectionId,
        baseRevision: 0,
        command: {
          type: "collection.update_preferences",
          payload: { timezone: "Europe/Berlin", dayRolloverHour: 5 },
        },
      });
      expect(prefRes.ok).toBe(true);

      // Create custom DeckPreset
      const presetRes = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-preset",
        collectionId: seed.collectionId,
        baseRevision: 1,
        command: {
          type: "deck_preset.create",
          payload: {
            id: "preset-fast",
            name: "Intensive",
            config: { ...DEFAULT_DECK_PRESET_CONFIG, newPerDay: 50 },
          },
        },
      });
      expect(presetRes.ok).toBe(true);

      // Create parent and child deck using custom preset
      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-deck-parent",
          collectionId: seed.collectionId,
          command: {
            type: "deck.create",
            payload: {
              id: "deck-root",
              parentDeckId: null,
              name: "Languages",
              presetId: "preset-fast",
            },
          },
        }).ok,
      ).toBe(true);

      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-deck-child",
          collectionId: seed.collectionId,
          command: {
            type: "deck.create",
            payload: {
              id: "deck-child",
              parentDeckId: "deck-root",
              name: "Japanese",
              presetId: "preset-fast",
            },
          },
        }).ok,
      ).toBe(true);

      // Moving deck-root under deck-child MUST fail with INVARIANT_VIOLATION (cycle)
      const cycleRes = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-cycle",
        collectionId: seed.collectionId,
        command: {
          type: "deck.move",
          payload: { id: "deck-root", parentDeckId: "deck-child" },
        },
      });
      expect(cycleRes.ok).toBe(false);
      if (!cycleRes.ok) {
        expect(cycleRes.code).toBe("INVARIANT_VIOLATION");
      }

      // Deleting Default preset MUST fail
      const delDefaultPreset = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-del-default-preset",
        collectionId: seed.collectionId,
        command: {
          type: "deck_preset.delete",
          payload: { id: seed.defaultPresetId },
        },
      });
      expect(delDefaultPreset.ok).toBe(false);

      // Deleting custom preset reassigns its decks back to Default preset atomically
      const delCustomPreset = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-del-fast-preset",
        collectionId: seed.collectionId,
        command: {
          type: "deck_preset.delete",
          payload: { id: "preset-fast" },
        },
      });
      expect(delCustomPreset.ok).toBe(true);
      const reassigned = conn.db.select().from(decks).where(eq(decks.id, "deck-root")).get();
      expect(reassigned?.presetId).toBe(seed.defaultPresetId);
      expect(
        conn.db.select().from(deckPresets).where(eq(deckPresets.id, "preset-fast")).get(),
      ).toBeUndefined();
    } finally {
      conn.close();
    }
  });

  test("creates Notes with Cards & Tags, records Attempt + Review with Sibling burial & Leech tag, and undoes via undoneAt", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    try {
      migrateDatabase(conn);
      const seed = setupSeededUser(conn, "usr-1", "alice@example.com");

      const reversedTemplates = conn.db
        .select()
        .from(cardTemplates)
        .where(eq(cardTemplates.noteTypeId, seed.standardNoteTypeIds.basic_reversed))
        .all();
      expect(reversedTemplates).toHaveLength(2);
      const [tpl1, tpl2] = reversedTemplates;
      if (!tpl1 || !tpl2) {
        throw new Error("Expected 2 templates for Basic (and reversed card)");
      }

      // Create Note with 2 sibling Cards and mixed-case duplicate Tags
      const createNoteRes = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-note-1",
        collectionId: seed.collectionId,
        command: {
          type: "note.create",
          payload: {
            id: "note-1",
            noteTypeId: seed.standardNoteTypeIds.basic_reversed,
            fields: { Front: "<b>Cat</b>", Back: "猫" },
            tags: ["Languages::Japanese", "languages::japanese", "Animals"],
            cards: [
              { id: "card-1", generationKey: tpl1.id, deckId: seed.defaultDeckId },
              { id: "card-2", generationKey: tpl2.id, deckId: seed.defaultDeckId },
            ],
          },
        },
      });
      expect(createNoteRes.ok).toBe(true);

      const noteRow = conn.db.select().from(notes).where(eq(notes.id, "note-1")).get();
      expect(noteRow?.sortFieldNormalized).toBe("cat");

      const noteTagRows = conn.db
        .select({ name: tags.name })
        .from(noteTags)
        .innerJoin(tags, eq(noteTags.tagId, tags.id))
        .where(eq(noteTags.noteId, "note-1"))
        .all();
      expect(noteTagRows.map((t) => t.name).sort()).toEqual(["Animals", "Languages::Japanese"]);

      // Record an Attempt on card-1
      const attemptRes = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-att-1",
        collectionId: seed.collectionId,
        command: {
          type: "attempt.create",
          payload: {
            id: "att-1",
            cardId: "card-1",
            seed: "card-1:0",
            submittedAnswer: "猫",
            gradingResult: {
              passed: true,
              expected: "猫",
              submitted: "猫",
              segments: [{ kind: "good", text: "猫" }],
            },
            createdAt: 1_750_000_000_000,
          },
        },
      });
      expect(attemptRes.ok).toBe(true);
      expect(conn.db.select().from(attempts).where(eq(attempts.id, "att-1")).get()).toBeDefined();

      // Record Review on card-1, burying sibling card-2 and adding leech tag
      const beforeState = createInitialSchedulingState(0);
      const nextState = {
        ...beforeState,
        state: "review" as const,
        dueDay: "2026-04-25",
        stability: 5.2,
        difficulty: 4.8,
        reps: 1,
        lapses: 0,
        scheduledDays: 5,
        lastReviewAt: 1_750_000_005_000,
        lastReviewStudyDay: "2026-04-20",
      };

      const reviewRes = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-rev-1",
        collectionId: seed.collectionId,
        command: {
          type: "review.record",
          payload: {
            id: "rev-1",
            cardId: "card-1",
            attemptId: "att-1",
            reviewedAt: 1_750_000_005_000,
            studyDay: "2026-04-20",
            kind: "learn",
            rating: 3,
            durationMs: 3200,
            cardStateBefore: "new",
            scheduledDaysBefore: null,
            elapsedDays: null,
            stateBefore: {
              scheduling: beforeState,
              buriedSiblingIds: ["card-2"],
              addedLeechTag: true,
            },
            nextScheduling: nextState,
            burySiblings: {
              cardIds: ["card-2"],
              untilDay: "2026-04-20",
            },
            addLeechTagToNote: true,
          },
        },
      });
      expect(reviewRes.ok).toBe(true);

      const updatedCard1 = conn.db.select().from(cards).where(eq(cards.id, "card-1")).get();
      expect(updatedCard1?.state).toBe("review");
      expect(updatedCard1?.dueDay).toBe("2026-04-25");
      expect(updatedCard1?.scheduledDays).toBe(5);
      expect(updatedCard1?.lastReviewStudyDay).toBe("2026-04-20");

      const buriedSibling = conn.db.select().from(cards).where(eq(cards.id, "card-2")).get();
      expect(buriedSibling?.buriedUntilDay).toBe("2026-04-20");
      expect(buriedSibling?.buryKind).toBe("sibling");

      const tagsAfterReview = conn.db
        .select({ nameNormalized: tags.nameNormalized })
        .from(noteTags)
        .innerJoin(tags, eq(noteTags.tagId, tags.id))
        .where(eq(noteTags.noteId, "note-1"))
        .all();
      expect(tagsAfterReview.some((t) => t.nameNormalized === "leech")).toBe(true);

      // Undo Review -> soft-retracts via undoneAt, restores card-1, unburies card-2, removes leech tag
      const undoRes = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-undo-1",
        collectionId: seed.collectionId,
        command: {
          type: "review.undo",
          payload: {
            reviewId: "rev-1",
            undoneAt: 1_750_000_010_000,
          },
        },
      });
      expect(undoRes.ok).toBe(true);

      const retractedReview = conn.db.select().from(reviews).where(eq(reviews.id, "rev-1")).get();
      expect(retractedReview?.undoneAt).toBe(1_750_000_010_000);

      const restoredCard1 = conn.db.select().from(cards).where(eq(cards.id, "card-1")).get();
      expect(restoredCard1?.state).toBe("new");
      expect(restoredCard1?.dueDay).toBeNull();
      expect(restoredCard1?.reps).toBe(0);

      const unburiedSibling = conn.db.select().from(cards).where(eq(cards.id, "card-2")).get();
      expect(unburiedSibling?.buriedUntilDay).toBeNull();
      expect(unburiedSibling?.buryKind).toBeNull();

      const tagsAfterUndo = conn.db
        .select({ nameNormalized: tags.nameNormalized })
        .from(noteTags)
        .innerJoin(tags, eq(noteTags.tagId, tags.id))
        .where(and(eq(noteTags.collectionId, seed.collectionId), eq(noteTags.noteId, "note-1")))
        .all();
      expect(tagsAfterUndo.some((t) => t.nameNormalized === "leech")).toBe(false);

      // Second undo with a new operationId rejects cleanly
      const secondUndo = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-undo-2",
        collectionId: seed.collectionId,
        command: {
          type: "review.undo",
          payload: { reviewId: "rev-1" },
        },
      });
      expect(secondUndo.ok).toBe(false);
      if (!secondUndo.ok) {
        expect(secondUndo.code).toBe("INVARIANT_VIOLATION");
      }

      // Batch update scheduling updates multiple cards atomically (e.g. Bury Note / Suspend Note)
      const batchRes = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-batch-bury",
        collectionId: seed.collectionId,
        command: {
          type: "card.batch_update_scheduling",
          payload: {
            updates: [
              {
                id: "card-1",
                scheduling: {
                  ...createInitialSchedulingState(0),
                  buriedUntilDay: "2026-04-20",
                  buryKind: "manual",
                },
              },
              {
                id: "card-2",
                scheduling: {
                  ...createInitialSchedulingState(1),
                  buriedUntilDay: "2026-04-20",
                  buryKind: "manual",
                },
              },
            ],
          },
        },
      });
      expect(batchRes.ok).toBe(true);
      if (batchRes.ok) {
        expect(batchRes.receipt.entityIds).toEqual(["card-1", "card-2"]);
      }
      expect(conn.db.select().from(cards).where(eq(cards.id, "card-1")).get()?.buriedUntilDay).toBe(
        "2026-04-20",
      );
      expect(conn.db.select().from(cards).where(eq(cards.id, "card-2")).get()?.buryKind).toBe(
        "manual",
      );

      // Batch update rolls back atomically if any target Card is missing
      const failedBatch = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-batch-fail",
        collectionId: seed.collectionId,
        command: {
          type: "card.batch_update_scheduling",
          payload: {
            updates: [
              {
                id: "card-1",
                scheduling: { ...createInitialSchedulingState(0), suspended: true },
              },
              {
                id: "card-missing",
                scheduling: { ...createInitialSchedulingState(1), suspended: true },
              },
            ],
          },
        },
      });
      expect(failedBatch.ok).toBe(false);
      expect(conn.db.select().from(cards).where(eq(cards.id, "card-1")).get()?.suspended).toBe(
        false,
      );
    } finally {
      conn.close();
    }
  });
});
