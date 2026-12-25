import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createInitialSchedulingState,
  DEFAULT_DECK_PRESET_CONFIG,
  type DeckOverrides,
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
  mediaAssets,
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
  return ensureUserCollectionSeeded(conn, id, { timezone: "UTC" });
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

  test("enforces HTML sanitization on note.create/note.update, Card generation invariants on note.create, and card-matched attemptId on review.record", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    try {
      migrateDatabase(conn);
      const seed = setupSeededUser(conn, "usr-1", "alice@example.com");

      const basicTemplates = conn.db
        .select()
        .from(cardTemplates)
        .where(eq(cardTemplates.noteTypeId, seed.standardNoteTypeIds.basic))
        .all();
      const basicTpl = basicTemplates[0];
      if (!basicTpl) throw new Error("Expected Basic card template");

      const reversedTemplates = conn.db
        .select()
        .from(cardTemplates)
        .where(eq(cardTemplates.noteTypeId, seed.standardNoteTypeIds.basic_reversed))
        .all();
      const [revTpl1, revTpl2] = reversedTemplates;
      if (!revTpl1 || !revTpl2) throw new Error("Expected 2 Basic (and reversed card) templates");

      conn.db
        .insert(mediaAssets)
        .values({
          id: "a1",
          collectionId: seed.collectionId,
          originalFilename: "a1.png",
          mimeType: "image/png",
          byteSize: 1,
          sha256: "a1",
          createdAt: 0,
        })
        .run();

      // 1. note.create strips unsafe HTML (<script>, onerror=...) and recomputes sortFieldNormalized from sanitized HTML
      const sanitizedCreate = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-note-xss-create",
        collectionId: seed.collectionId,
        command: {
          type: "note.create",
          payload: {
            id: "note-xss",
            noteTypeId: seed.standardNoteTypeIds.basic,
            fields: {
              Front:
                '<b>Hello</b><script>alert("xss")</script><img src="openstudy-media://a1" onerror="evil()" alt="pic">',
              Back: '<div onclick="steal()">World</div><script>bad()</script>',
            },
            tags: [],
            cards: [{ id: "card-xss-1", generationKey: basicTpl.id, deckId: seed.defaultDeckId }],
          },
        },
      });
      expect(sanitizedCreate.ok).toBe(true);

      const storedNote = conn.db.select().from(notes).where(eq(notes.id, "note-xss")).get();
      expect(storedNote).toBeDefined();
      const storedFields = JSON.parse(storedNote?.fieldsJson ?? "{}") as Record<string, string>;
      expect(storedFields.Front).not.toContain("<script");
      expect(storedFields.Front).not.toContain("onerror");
      expect(storedFields.Front).toContain("<b>Hello</b>");
      expect(storedFields.Back).not.toContain("<script");
      expect(storedFields.Back).not.toContain("onclick");
      expect(storedFields.Back).toBe("<div>World</div>");
      expect(storedNote?.sortFieldNormalized).toBe("hello");

      // 2. note.update sanitizes updated fields and recomputes sortFieldNormalized from sanitized fields
      const sanitizedUpdate = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-note-xss-update",
        collectionId: seed.collectionId,
        command: {
          type: "note.update",
          payload: {
            id: "note-xss",
            fields: {
              Front: '<script>evilSort()</script><i>Updated</i><img src="x" onerror="boom()">',
              Back: '<span onmouseover="bad()">Answer</span>',
            },
          },
        },
      });
      expect(sanitizedUpdate.ok).toBe(true);

      const updatedNote = conn.db.select().from(notes).where(eq(notes.id, "note-xss")).get();
      const updatedFields = JSON.parse(updatedNote?.fieldsJson ?? "{}") as Record<string, string>;
      expect(updatedFields.Front).not.toContain("<script");
      expect(updatedFields.Front).not.toContain("onerror");
      expect(updatedFields.Front).toContain("<i>Updated</i>");
      expect(updatedFields.Back).toBe("<span>Answer</span>");
      expect(updatedNote?.sortFieldNormalized).toBe("updated");

      // 3. note.create rejects script-only / empty Front (generates zero Cards)
      const emptyFrontRes = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-note-empty-front",
        collectionId: seed.collectionId,
        command: {
          type: "note.create",
          payload: {
            id: "note-empty",
            noteTypeId: seed.standardNoteTypeIds.basic,
            fields: { Front: "<script>alert(1)</script>   ", Back: "Only back" },
            tags: [],
            cards: [{ id: "card-empty-1", generationKey: basicTpl.id, deckId: seed.defaultDeckId }],
          },
        },
      });
      expect(emptyFrontRes.ok).toBe(false);
      if (!emptyFrontRes.ok) {
        expect(emptyFrontRes.code).toBe("INVARIANT_VIOLATION");
      }

      // 4. note.create rejects invalid generationKey
      const badGenKeyRes = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-note-bad-genkey",
        collectionId: seed.collectionId,
        command: {
          type: "note.create",
          payload: {
            id: "note-bad-key",
            noteTypeId: seed.standardNoteTypeIds.basic,
            fields: { Front: "Valid front", Back: "Valid back" },
            tags: [],
            cards: [
              {
                id: "card-bad-key-1",
                generationKey: "nonexistent-tpl",
                deckId: seed.defaultDeckId,
              },
            ],
          },
        },
      });
      expect(badGenKeyRes.ok).toBe(false);
      if (!badGenKeyRes.ok) {
        expect(badGenKeyRes.code).toBe("INVARIANT_VIOLATION");
      }

      // 5. note.create rejects missing active Card for Basic (and reversed card)
      const incompleteCardsRes = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-note-incomplete-cards",
        collectionId: seed.collectionId,
        command: {
          type: "note.create",
          payload: {
            id: "note-incomplete",
            noteTypeId: seed.standardNoteTypeIds.basic_reversed,
            fields: { Front: "Front", Back: "Back" },
            tags: [],
            cards: [{ id: "card-inc-1", generationKey: revTpl1.id, deckId: seed.defaultDeckId }],
          },
        },
      });
      expect(incompleteCardsRes.ok).toBe(false);
      if (!incompleteCardsRes.ok) {
        expect(incompleteCardsRes.code).toBe("INVARIANT_VIOLATION");
      }

      // 6. review.record rejects an attemptId belonging to a different Card in the same Collection
      const siblingNoteRes = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-note-rev-attempt-check",
        collectionId: seed.collectionId,
        command: {
          type: "note.create",
          payload: {
            id: "note-rev-check",
            noteTypeId: seed.standardNoteTypeIds.basic_reversed,
            fields: { Front: "Q", Back: "A" },
            tags: [],
            cards: [
              { id: "card-a", generationKey: revTpl1.id, deckId: seed.defaultDeckId },
              { id: "card-b", generationKey: revTpl2.id, deckId: seed.defaultDeckId },
            ],
          },
        },
      });
      expect(siblingNoteRes.ok).toBe(true);

      const attOnCardA = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-att-card-a",
        collectionId: seed.collectionId,
        command: {
          type: "attempt.create",
          payload: {
            id: "att-card-a",
            cardId: "card-a",
            seed: "card-a:0",
            submittedAnswer: "A",
            gradingResult: { passed: true, expected: "A", submitted: "A" },
          },
        },
      });
      expect(attOnCardA.ok).toBe(true);

      const crossCardReview = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-rev-cross-card-attempt",
        collectionId: seed.collectionId,
        command: {
          type: "review.record",
          payload: {
            id: "rev-cross-card",
            cardId: "card-b",
            attemptId: "att-card-a",
            reviewedAt: 1_750_000_005_000,
            studyDay: "2026-04-20",
            kind: "learn",
            rating: 3,
            durationMs: 2500,
            cardStateBefore: "new",
            scheduledDaysBefore: null,
            elapsedDays: null,
            stateBefore: {
              scheduling: createInitialSchedulingState(0),
              buriedSiblingIds: [],
              addedLeechTag: false,
            },
            nextScheduling: {
              ...createInitialSchedulingState(0),
              state: "learning",
              dueAt: 1_750_000_605_000,
            },
          },
        },
      });
      expect(crossCardReview.ok).toBe(false);
      if (!crossCardReview.ok) {
        expect(crossCardReview.code).toBe("INVARIANT_VIOLATION");
      }
      expect(
        conn.db.select().from(reviews).where(eq(reviews.id, "rev-cross-card")).get(),
      ).toBeUndefined();
    } finally {
      conn.close();
    }
  });

  test("rejects review.record on suspended, currently buried, or mismatched Filtered Deck Cards", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    const now = Date.UTC(2026, 6, 10, 12, 0, 0); // 2026-07-10 UTC
    try {
      migrateDatabase(conn);
      const seed = setupSeededUser(conn, "usr-rev-guard", "rev-guard@example.com");
      const basicTpl = conn.db
        .select()
        .from(cardTemplates)
        .where(eq(cardTemplates.noteTypeId, seed.standardNoteTypeIds.basic))
        .all()[0];
      if (!basicTpl) {
        throw new Error("Expected Basic template");
      }

      const createCard = (
        noteId: string,
        cardId: string,
        front: string,
        schedulingOverrides: Partial<ReturnType<typeof createInitialSchedulingState>> = {},
      ) => {
        expect(
          executeCollectionCommand(
            conn,
            {
              schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
              operationId: `op-note-${cardId}`,
              collectionId: seed.collectionId,
              command: {
                type: "note.create",
                payload: {
                  id: noteId,
                  noteTypeId: seed.standardNoteTypeIds.basic,
                  fields: { Front: front, Back: "Back" },
                  tags: [],
                  cards: [
                    {
                      id: cardId,
                      generationKey: basicTpl.id,
                      deckId: seed.defaultDeckId,
                      scheduling: {
                        ...createInitialSchedulingState(0),
                        ...schedulingOverrides,
                      },
                    },
                  ],
                },
              },
            },
            { now },
          ).ok,
        ).toBe(true);
      };

      createCard("n-susp", "c-susp", "Suspended card", { suspended: true });
      createCard("n-buried", "c-buried", "Buried card", {
        buriedUntilDay: "2026-07-10",
        buryKind: "manual",
      });
      createCard("n-normal", "c-normal", "Normal card");
      createCard("n-cram", "c-cram", "Cram deck card");
      createCard("n-resched", "c-resched", "Reschedule deck card");

      // Create cram-mode and reschedule-mode Filtered Decks pulling c-cram and c-resched
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-fd-cram",
            collectionId: seed.collectionId,
            command: {
              type: "filtered_deck.create",
              payload: {
                id: "fd-cram",
                name: "Cram Session",
                filters: [{ search: '"Cram deck card"', limit: 10, order: "order_added" }],
                reschedule: false,
                buildNow: true,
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
            operationId: "op-fd-resched",
            collectionId: seed.collectionId,
            command: {
              type: "filtered_deck.create",
              payload: {
                id: "fd-resched",
                name: "Focused Session",
                filters: [{ search: '"Reschedule deck card"', limit: 10, order: "order_added" }],
                reschedule: true,
                buildNow: true,
              },
            },
          },
          { now },
        ).ok,
      ).toBe(true);

      const makeReviewCmd = (
        opId: string,
        revId: string,
        cardId: string,
        opts: {
          studyDay?: string;
          kind?: "learn" | "review" | "relearn" | "cram";
          expectedFilteredDeckId?: string | null;
        } = {},
      ) =>
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: opId,
            collectionId: seed.collectionId,
            command: {
              type: "review.record",
              payload: {
                id: revId,
                cardId,
                attemptId: null,
                reviewedAt: now,
                studyDay: opts.studyDay ?? "2026-07-10",
                kind: opts.kind ?? "learn",
                rating: 3,
                durationMs: 1200,
                cardStateBefore: "new",
                scheduledDaysBefore: null,
                elapsedDays: null,
                stateBefore: {
                  scheduling: createInitialSchedulingState(0),
                  buriedSiblingIds: [],
                  addedLeechTag: false,
                },
                nextScheduling: {
                  ...createInitialSchedulingState(0),
                  state: "learning",
                  dueAt: now + 600_000,
                },
                ...(opts.expectedFilteredDeckId !== undefined
                  ? { expectedFilteredDeckId: opts.expectedFilteredDeckId }
                  : {}),
              },
            },
          },
          { now },
        );

      // 1. Reject suspended Card
      const suspRes = makeReviewCmd("op-rev-susp", "rev-susp", "c-susp");
      expect(suspRes.ok).toBe(false);
      if (!suspRes.ok) expect(suspRes.code).toBe("INVARIANT_VIOLATION");

      // 2. Reject currently buried Card (buriedUntilDay >= studyDay)
      const buriedRes = makeReviewCmd("op-rev-buried", "rev-buried", "c-buried", {
        studyDay: "2026-07-10",
      });
      expect(buriedRes.ok).toBe(false);
      if (!buriedRes.ok) expect(buriedRes.code).toBe("INVARIANT_VIOLATION");

      // 2b. Allow once burial expired (buriedUntilDay < studyDay)
      const expiredBuriedRes = makeReviewCmd("op-rev-buried-nextday", "rev-buried-ok", "c-buried", {
        studyDay: "2026-07-11",
      });
      expect(expiredBuriedRes.ok).toBe(true);

      // 3. Reject cram Review on Card outside a Filtered Deck
      const cramNormalRes = makeReviewCmd("op-rev-cram-normal", "rev-cram-normal", "c-normal", {
        kind: "cram",
      });
      expect(cramNormalRes.ok).toBe(false);
      if (!cramNormalRes.ok) expect(cramNormalRes.code).toBe("INVARIANT_VIOLATION");

      // 4. Reject non-cram Review on Card in a cram-mode Filtered Deck
      const nonCramOnCramFd = makeReviewCmd("op-rev-cram-mismatch", "rev-cram-bad", "c-cram", {
        kind: "learn",
      });
      expect(nonCramOnCramFd.ok).toBe(false);
      if (!nonCramOnCramFd.ok) expect(nonCramOnCramFd.code).toBe("INVARIANT_VIOLATION");

      // 5. Reject cram Review on Card in a reschedule-mode Filtered Deck
      const cramOnReschedFd = makeReviewCmd(
        "op-rev-resched-mismatch",
        "rev-resched-bad",
        "c-resched",
        {
          kind: "cram",
        },
      );
      expect(cramOnReschedFd.ok).toBe(false);
      if (!cramOnReschedFd.ok) expect(cramOnReschedFd.code).toBe("INVARIANT_VIOLATION");

      // 6. Reject mismatched expectedFilteredDeckId (e.g. rating outside Filtered Deck or wrong Filtered Deck)
      const wrongFdRes = makeReviewCmd("op-rev-wrong-fd", "rev-wrong-fd", "c-resched", {
        kind: "learn",
        expectedFilteredDeckId: null,
      });
      expect(wrongFdRes.ok).toBe(false);
      if (!wrongFdRes.ok) expect(wrongFdRes.code).toBe("INVARIANT_VIOLATION");

      // 7. Valid cram Review on cram-mode Filtered Deck with matching expectedFilteredDeckId succeeds
      const validCramRes = makeReviewCmd("op-rev-cram-valid", "rev-cram-ok", "c-cram", {
        kind: "cram",
        expectedFilteredDeckId: "fd-cram",
      });
      expect(validCramRes.ok).toBe(true);
    } finally {
      conn.close();
    }
  });

  test("enforces CardRuntime Cloze listCards invariants and HTML sanitization inside note.create", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    try {
      migrateDatabase(conn);
      const seed = setupSeededUser(conn, "usr-cloze", "cloze@example.com");

      // 1. Rejects zero-cloze Note creation
      const zeroCloze = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-cloze-zero",
        collectionId: seed.collectionId,
        command: {
          type: "note.create",
          payload: {
            id: "note-cloze-zero",
            noteTypeId: seed.clozeNoteTypeId,
            fields: {
              Text: "No cloze deletions here {{c0::invalid}}",
              "Back Extra": "",
            },
            tags: [],
            cards: [{ id: "card-cz-1", generationKey: "c1", deckId: seed.defaultDeckId }],
          },
        },
      });
      expect(zeroCloze.ok).toBe(false);
      if (!zeroCloze.ok) {
        expect(zeroCloze.code).toBe("INVARIANT_VIOLATION");
      }

      // 2. Rejects missing active ordinal when multi-ordinal Cloze Note supplies incomplete cards
      const missingOrdinal = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-cloze-missing",
        collectionId: seed.collectionId,
        command: {
          type: "note.create",
          payload: {
            id: "note-cloze-missing",
            noteTypeId: seed.clozeNoteTypeId,
            fields: {
              Text: "{{c1::Tokyo}} is in {{c3::Japan}}",
              "Back Extra": "",
            },
            tags: [],
            cards: [{ id: "card-cm-1", generationKey: "c1", deckId: seed.defaultDeckId }],
          },
        },
      });
      expect(missingOrdinal.ok).toBe(false);
      if (!missingOrdinal.ok) {
        expect(missingOrdinal.code).toBe("INVARIANT_VIOLATION");
      }

      // 3. Succeeds for multi-ordinal nested Cloze Note with stable generation keys and sanitized HTML
      const validCloze = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-cloze-valid",
        collectionId: seed.collectionId,
        command: {
          type: "note.create",
          payload: {
            id: "note-cloze-valid",
            noteTypeId: seed.clozeNoteTypeId,
            fields: {
              Text: "{{c1::The {{c2::<b>mitochondria</b><script>evil()</script>::organelle}} produces {{c1,3::ATP}}}}",
              "Back Extra": '<p onclick="bad()">Cell biology</p>',
            },
            tags: ["science::biology"],
            cards: [
              { id: "card-cl-1", generationKey: "c1", deckId: seed.defaultDeckId },
              { id: "card-cl-2", generationKey: "c2", deckId: seed.defaultDeckId },
              { id: "card-cl-3", generationKey: "c3", deckId: seed.defaultDeckId },
            ],
          },
        },
      });
      expect(validCloze.ok).toBe(true);

      const storedNote = conn.db.select().from(notes).where(eq(notes.id, "note-cloze-valid")).get();
      const storedFields = JSON.parse(storedNote?.fieldsJson ?? "{}") as Record<string, string>;
      expect(storedFields.Text).not.toContain("<script");
      expect(storedFields.Text).toContain("<b>mitochondria</b>");
      expect(storedFields["Back Extra"]).toBe("<p>Cell biology</p>");

      const storedCards = conn.db
        .select()
        .from(cards)
        .where(eq(cards.noteId, "note-cloze-valid"))
        .all();
      expect(storedCards.map((c) => c.generationKey).sort()).toEqual(["c1", "c2", "c3"]);
    } finally {
      conn.close();
    }
  });

  test("persists and merges Collection uiPreferences (Browser column visibility & sort order) across updates", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    try {
      migrateDatabase(conn);
      const seed = setupSeededUser(conn, "usr-ui-prefs", "ui@example.com");

      const firstUpdate = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-ui-1",
        collectionId: seed.collectionId,
        command: {
          type: "collection.update_preferences",
          payload: {
            uiPreferences: {
              browser: {
                cardsVisibleColumns: ["sortField", "homeDeck", "difficulty", "reps"],
                cardsSortBy: "difficulty",
                cardsSortDirection: "desc",
              },
            },
          },
        },
      });
      expect(firstUpdate.ok).toBe(true);

      // Partial second update preserves first update's fields while updating notes sort
      const secondUpdate = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-ui-2",
        collectionId: seed.collectionId,
        command: {
          type: "collection.update_preferences",
          payload: {
            uiPreferences: {
              browser: {
                notesSortBy: "createdAt",
                notesSortDirection: "asc",
                inspectorPosition: "bottom",
              },
            },
          },
        },
      });
      expect(secondUpdate.ok).toBe(true);

      const colRow = conn.db
        .select()
        .from(collections)
        .where(eq(collections.id, seed.collectionId))
        .get();
      expect(colRow).toBeDefined();
      const parsed = JSON.parse(colRow?.uiPreferencesJson ?? "{}") as {
        browser: {
          cardsVisibleColumns: string[];
          cardsSortBy: string;
          cardsSortDirection: string;
          notesSortBy: string;
          notesSortDirection: string;
          inspectorPosition: string;
        };
      };
      expect(parsed.browser.cardsVisibleColumns).toEqual([
        "sortField",
        "homeDeck",
        "difficulty",
        "reps",
      ]);
      expect(parsed.browser.cardsSortBy).toBe("difficulty");
      expect(parsed.browser.cardsSortDirection).toBe("desc");
      expect(parsed.browser.notesSortBy).toBe("createdAt");
      expect(parsed.browser.notesSortDirection).toBe("asc");
      expect(parsed.browser.inspectorPosition).toBe("bottom");
    } finally {
      conn.close();
    }
  });

  test("persists and merges Collection uiPreferences.study alongside browser preferences", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    try {
      migrateDatabase(conn);
      const seed = setupSeededUser(conn, "usr-study-prefs", "study-prefs@example.com");

      // First persist browser preference
      const browserUpdate = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-study-ui-browser",
        collectionId: seed.collectionId,
        command: {
          type: "collection.update_preferences",
          payload: {
            uiPreferences: {
              browser: {
                cardsSortBy: "lapses",
              },
            },
          },
        },
      });
      expect(browserUpdate.ok).toBe(true);

      // Update a subset of study preferences
      const studyUpdate1 = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-study-ui-1",
        collectionId: seed.collectionId,
        command: {
          type: "collection.update_preferences",
          payload: {
            uiPreferences: {
              study: {
                showRemainingCounts: false,
                showReviewTimer: true,
                swipeGesturesEnabled: true,
              },
            },
          },
        },
      });
      expect(studyUpdate1.ok).toBe(true);

      // Partial update preserves previous study & browser settings
      const studyUpdate2 = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-study-ui-2",
        collectionId: seed.collectionId,
        command: {
          type: "collection.update_preferences",
          payload: {
            uiPreferences: {
              study: {
                showNextIntervals: false,
                wakeLockEnabled: false,
              },
            },
          },
        },
      });
      expect(studyUpdate2.ok).toBe(true);

      const colRow = conn.db
        .select()
        .from(collections)
        .where(eq(collections.id, seed.collectionId))
        .get();
      expect(colRow).toBeDefined();
      const parsed = JSON.parse(colRow?.uiPreferencesJson ?? "{}") as {
        browser: { cardsSortBy: string };
        study: {
          showRemainingCounts: boolean;
          showNextIntervals: boolean;
          showReviewTimer: boolean;
          swipeGesturesEnabled: boolean;
          wakeLockEnabled: boolean;
        };
      };
      expect(parsed.browser.cardsSortBy).toBe("lapses");
      expect(parsed.study).toEqual({
        showRemainingCounts: false,
        showNextIntervals: false,
        showReviewTimer: true,
        swipeGesturesEnabled: true,
        wakeLockEnabled: false,
      });
    } finally {
      conn.close();
    }
  });
});

test("deck.update keeps legacy dated limits when setting permanent limits unless explicitly cleared", () => {
  const conn = openDatabase({ dataDir: createTempDir() });
  try {
    migrateDatabase(conn);
    const { collectionId, defaultDeckId } = setupSeededUser(conn, "alice", "alice@example.com");
    const legacy = { newPerDay: 5, studyDay: "2026-06-01" } as const;
    const permanent = { newPerDay: 10 };
    function update(overrides: DeckOverrides) {
      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: crypto.randomUUID(),
          collectionId,
          command: { type: "deck.update", payload: { id: defaultDeckId, overrides } },
        }).ok,
      ).toBe(true);
      const deck = conn.db.select().from(decks).where(eq(decks.id, defaultDeckId)).get();
      return JSON.parse(deck?.overridesJson ?? "{}");
    }
    expect(update({ dailyLimits: legacy })).toEqual({ dailyLimits: legacy });
    expect(update({ dailyLimits: permanent })).toEqual({
      dailyLimits: permanent,
      todayDailyLimits: legacy,
    });
    expect(update({ dailyLimits: null })).toEqual({ todayDailyLimits: legacy });
    expect(update({ todayDailyLimits: null })).toEqual({});
    expect(update({ dailyLimits: legacy })).toEqual({ dailyLimits: legacy });
    expect(update({ dailyLimits: permanent, todayDailyLimits: null })).toEqual({
      dailyLimits: permanent,
    });
  } finally {
    conn.close();
  }
});
