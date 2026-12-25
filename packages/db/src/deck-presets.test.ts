import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createInitialSchedulingState,
  DEFAULT_DECK_PRESET_CONFIG,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  FSRS_6_DEFAULT_WEIGHTS,
  type ReviewStateBeforeSnapshot,
} from "@openstudy/domain";
import { and, eq } from "drizzle-orm";
import {
  cards,
  decks,
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  getNoteTypeById,
  migrateDatabase,
  openDatabase,
  previewDeckPresetReschedule,
  reviews,
  user,
} from "./index";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-db-presets-test-"));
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

describe("@openstudy/db Deck Presets, apply_preset_to_subdecks & bulk reschedule", () => {
  test("deck.apply_preset_to_subdecks updates target Deck and all active descendants without touching sibling or trashed Decks", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    try {
      migrateDatabase(conn);
      const seed = setupSeededUser(conn, "usr-1", "alice@example.com");

      // Create custom preset
      const presetRes = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-create-preset",
          collectionId: seed.collectionId,
          command: {
            type: "deck_preset.create",
            payload: {
              id: "preset-custom",
              name: "Intensive",
              config: { ...DEFAULT_DECK_PRESET_CONFIG, desiredRetention: 0.94 },
            },
          },
        },
        { actorUserId: "usr-1" },
      );
      expect(presetRes.ok).toBe(true);

      // Create hierarchy: Root -> Child -> Grandchild, Root -> TrashedChild, Sibling
      for (const item of [
        { id: "d-root", parentDeckId: null, name: "Languages" },
        { id: "d-child", parentDeckId: "d-root", name: "Japanese" },
        { id: "d-grand", parentDeckId: "d-child", name: "Vocab" },
        { id: "d-trashed-child", parentDeckId: "d-root", name: "Archived" },
        { id: "d-sibling", parentDeckId: null, name: "History" },
      ]) {
        const res = executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: `op-create-${item.id}`,
            collectionId: seed.collectionId,
            command: {
              type: "deck.create",
              payload: {
                id: item.id,
                parentDeckId: item.parentDeckId,
                name: item.name,
                presetId: seed.defaultPresetId,
              },
            },
          },
          { actorUserId: "usr-1" },
        );
        expect(res.ok).toBe(true);
      }

      // Trash one child subdeck
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-trash-child",
            collectionId: seed.collectionId,
            command: { type: "deck.trash", payload: { id: "d-trashed-child" } },
          },
          { actorUserId: "usr-1" },
        ).ok,
      ).toBe(true);

      // Apply preset-custom to d-root subtree
      const applyRes = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-apply-subtree",
          collectionId: seed.collectionId,
          command: {
            type: "deck.apply_preset_to_subdecks",
            payload: { id: "d-root", presetId: "preset-custom" },
          },
        },
        { actorUserId: "usr-1" },
      );
      expect(applyRes.ok).toBe(true);
      if (!applyRes.ok) throw new Error(applyRes.message);
      expect(new Set(applyRes.receipt.entityIds)).toEqual(
        new Set(["d-root", "d-child", "d-grand"]),
      );

      const deckRows = conn.db
        .select({ id: decks.id, presetId: decks.presetId })
        .from(decks)
        .where(eq(decks.collectionId, seed.collectionId))
        .all();
      const presetByDeck = new Map(deckRows.map((row) => [row.id, row.presetId]));

      expect(presetByDeck.get("d-root")).toBe("preset-custom");
      expect(presetByDeck.get("d-child")).toBe("preset-custom");
      expect(presetByDeck.get("d-grand")).toBe("preset-custom");
      // Trashed child and unrelated sibling remain on default preset
      expect(presetByDeck.get("d-trashed-child")).toBe(seed.defaultPresetId);
      expect(presetByDeck.get("d-sibling")).toBe(seed.defaultPresetId);

      // Deleting non-default preset reassigns all 3 Decks back to defaultPresetId
      const delRes = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-delete-preset",
          collectionId: seed.collectionId,
          command: { type: "deck_preset.delete", payload: { id: "preset-custom" } },
        },
        { actorUserId: "usr-1" },
      );
      expect(delRes.ok).toBe(true);
      const afterDelRows = conn.db
        .select({ id: decks.id, presetId: decks.presetId })
        .from(decks)
        .where(eq(decks.collectionId, seed.collectionId))
        .all();
      for (const row of afterDelRows) {
        expect(row.presetId).toBe(seed.defaultPresetId);
      }

      // Deleting default preset is blocked
      const delDefault = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-delete-default",
          collectionId: seed.collectionId,
          command: { type: "deck_preset.delete", payload: { id: seed.defaultPresetId } },
        },
        { actorUserId: "usr-1" },
      );
      expect(delDefault.ok).toBe(false);
      if (!delDefault.ok) {
        expect(delDefault.code).toBe("INVARIANT_VIOLATION");
      }
    } finally {
      conn.close();
    }
  });

  test("saving a Deck Preset never auto-reschedules Cards; opt-in preview & deck_preset.reschedule_cards updates due dates and logs rescheduled Reviews", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    try {
      migrateDatabase(conn);
      const seed = setupSeededUser(conn, "usr-1", "alice@example.com");
      const now = Date.UTC(2026, 5, 15, 10, 0, 0); // 2026-06-15

      // Seed a Note with a review-state Card in Default Deck
      const basicType = getNoteTypeById(conn, seed.collectionId, seed.builtInNoteTypeIds.basic);
      if (!basicType?.cardTemplates[0]) {
        throw new Error("Basic Note Type missing");
      }
      const basicGenKey = basicType.cardTemplates[0].id;
      const createNoteRes = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-note-1",
          collectionId: seed.collectionId,
          command: {
            type: "note.create",
            payload: {
              id: "note-1",
              noteTypeId: basicType.id,
              fields: { Front: "Mitochondria", Back: "Powerhouse of the cell" },
              tags: [],
              cards: [
                {
                  id: "card-1",
                  generationKey: basicGenKey,
                  deckId: seed.defaultDeckId,
                  scheduling: {
                    ...createInitialSchedulingState(0),
                    state: "review",
                    stability: 40,
                    difficulty: 5,
                    reps: 5,
                    scheduledDays: 40,
                    lastReviewAt: Date.UTC(2026, 5, 5, 10, 0, 0),
                    lastReviewStudyDay: "2026-06-05",
                    dueDay: "2026-07-15",
                  },
                },
              ],
            },
          },
        },
        { actorUserId: "usr-1", now },
      );
      expect(createNoteRes.ok).toBe(true);

      // Update Default Preset: raise desiredRetention to 0.97 & lower maximumInterval to 12
      const updateRes = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-update-preset",
          collectionId: seed.collectionId,
          command: {
            type: "deck_preset.update",
            payload: {
              id: seed.defaultPresetId,
              config: {
                ...DEFAULT_DECK_PRESET_CONFIG,
                desiredRetention: 0.97,
                maximumInterval: 12,
              },
            },
          },
        },
        { actorUserId: "usr-1", now },
      );
      expect(updateRes.ok).toBe(true);

      // Invariant: saving preset MUST NOT auto-reschedule card-1 or insert any Reviews!
      const cardAfterSave = conn.db
        .select()
        .from(cards)
        .where(and(eq(cards.collectionId, seed.collectionId), eq(cards.id, "card-1")))
        .get();
      expect(cardAfterSave?.dueDay).toBe("2026-07-15");
      expect(cardAfterSave?.scheduledDays).toBe(40);
      expect(
        conn.db.select().from(reviews).where(eq(reviews.collectionId, seed.collectionId)).all(),
      ).toHaveLength(0);

      // Preview opt-in reschedule (memory_state)
      const preview = previewDeckPresetReschedule(conn, seed.collectionId, {
        presetId: seed.defaultPresetId,
        mode: "memory_state",
        now,
      });
      expect(preview).not.toBeNull();
      expect(preview?.affectedCount).toBe(1);
      expect(preview?.movedEarlierCount).toBe(1);
      expect(preview?.sampleChanges[0]).toMatchObject({
        cardId: "card-1",
        deckPath: "Default",
        oldDueDay: "2026-07-15",
      });
      expect(preview?.sampleChanges[0]?.newIntervalDays).toBeLessThanOrEqual(12);

      // Execute opt-in bulk reschedule command
      const reschedRes = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-reschedule-1",
          collectionId: seed.collectionId,
          command: {
            type: "deck_preset.reschedule_cards",
            payload: {
              presetId: seed.defaultPresetId,
              mode: "memory_state",
            },
          },
        },
        { actorUserId: "usr-1", now },
      );
      expect(reschedRes.ok).toBe(true);
      if (!reschedRes.ok) throw new Error(reschedRes.message);
      expect(reschedRes.receipt.entityIds).toEqual(["card-1"]);

      // Card due date & interval updated, and a `rescheduled` Review was logged with stateBefore snapshot
      const cardAfterResched = conn.db
        .select()
        .from(cards)
        .where(and(eq(cards.collectionId, seed.collectionId), eq(cards.id, "card-1")))
        .get();
      expect(cardAfterResched?.dueDay).toBe(preview?.sampleChanges[0]?.newDueDay);
      expect(cardAfterResched?.scheduledDays).toBeLessThanOrEqual(12);

      const loggedReviews = conn.db
        .select()
        .from(reviews)
        .where(eq(reviews.collectionId, seed.collectionId))
        .all();
      expect(loggedReviews).toHaveLength(1);
      expect(loggedReviews[0]?.kind).toBe("rescheduled");
      expect(loggedReviews[0]?.rating).toBeNull();
      expect(loggedReviews[0]?.durationMs).toBe(0);
      expect(loggedReviews[0]?.cardStateBefore).toBe("review");
      expect(loggedReviews[0]?.scheduledDaysBefore).toBe(40);
      const snapshot = JSON.parse(
        loggedReviews[0]?.stateBeforeJson ?? "{}",
      ) as ReviewStateBeforeSnapshot;
      expect(snapshot.scheduling.dueDay).toBe("2026-07-15");

      // Idempotent retry does not duplicate rescheduled Review
      const retry = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-reschedule-1",
          collectionId: seed.collectionId,
          command: {
            type: "deck_preset.reschedule_cards",
            payload: {
              presetId: seed.defaultPresetId,
              mode: "memory_state",
            },
          },
        },
        { actorUserId: "usr-1", now },
      );
      expect(retry.ok).toBe(true);
      if (retry.ok) {
        expect(retry.receipt.replayed).toBe(true);
      }
      expect(
        conn.db.select().from(reviews).where(eq(reviews.collectionId, seed.collectionId)).all(),
      ).toHaveLength(1);
    } finally {
      conn.close();
    }
  });

  test("deck_preset.reschedule_cards in replay_history mode replays non-undone Reviews on FSRS weight changes", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    try {
      migrateDatabase(conn);
      const seed = setupSeededUser(conn, "usr-1", "alice@example.com");
      const now = Date.UTC(2026, 5, 20, 10, 0, 0);
      const basicType = getNoteTypeById(conn, seed.collectionId, seed.builtInNoteTypeIds.basic);
      if (!basicType?.cardTemplates[0]) {
        throw new Error("Basic Note Type missing");
      }
      const basicGenKey = basicType.cardTemplates[0].id;

      // Seed Note + Card
      const noteRes = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-note-replay",
          collectionId: seed.collectionId,
          command: {
            type: "note.create",
            payload: {
              id: "note-r",
              noteTypeId: basicType.id,
              fields: { Front: "ATP", Back: "Energy currency" },
              tags: [],
              cards: [{ id: "card-r", generationKey: basicGenKey, deckId: seed.defaultDeckId }],
            },
          },
        },
        { actorUserId: "usr-1", now: Date.UTC(2026, 5, 15, 10, 0, 0) },
      );
      expect(noteRes.ok).toBe(true);

      // Record two real Reviews on 2026-06-15 and 2026-06-18
      const rev1State = {
        ...createInitialSchedulingState(0),
        state: "review" as const,
        stability: 2.3,
        difficulty: 5.0,
        reps: 1,
        scheduledDays: 2,
        lastReviewAt: Date.UTC(2026, 5, 15, 10, 0, 0),
        lastReviewStudyDay: "2026-06-15",
        dueDay: "2026-06-17",
      };
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-rev-1",
            collectionId: seed.collectionId,
            command: {
              type: "review.record",
              payload: {
                id: "rev-1",
                cardId: "card-r",
                attemptId: null,
                reviewedAt: Date.UTC(2026, 5, 15, 10, 0, 0),
                studyDay: "2026-06-15",
                kind: "learn",
                rating: 3,
                durationMs: 2000,
                cardStateBefore: "new",
                scheduledDaysBefore: null,
                elapsedDays: null,
                stateBefore: {
                  scheduling: createInitialSchedulingState(0),
                  buriedSiblingIds: [],
                  addedLeechTag: false,
                },
                nextScheduling: rev1State,
              },
            },
          },
          { actorUserId: "usr-1", now: Date.UTC(2026, 5, 15, 10, 0, 0) },
        ).ok,
      ).toBe(true);

      const rev2State = {
        ...rev1State,
        stability: 5.2,
        difficulty: 4.9,
        reps: 2,
        scheduledDays: 5,
        lastReviewAt: Date.UTC(2026, 5, 18, 10, 0, 0),
        lastReviewStudyDay: "2026-06-18",
        dueDay: "2026-06-23",
      };
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-rev-2",
            collectionId: seed.collectionId,
            command: {
              type: "review.record",
              payload: {
                id: "rev-2",
                cardId: "card-r",
                attemptId: null,
                reviewedAt: Date.UTC(2026, 5, 18, 10, 0, 0),
                studyDay: "2026-06-18",
                kind: "review",
                rating: 3,
                durationMs: 1800,
                cardStateBefore: "review",
                scheduledDaysBefore: 2,
                elapsedDays: 3,
                stateBefore: {
                  scheduling: rev1State,
                  buriedSiblingIds: [],
                  addedLeechTag: false,
                },
                nextScheduling: rev2State,
              },
            },
          },
          { actorUserId: "usr-1", now: Date.UTC(2026, 5, 18, 10, 0, 0) },
        ).ok,
      ).toBe(true);

      // Change FSRS weights dramatically
      const customWeights = [...FSRS_6_DEFAULT_WEIGHTS];
      customWeights[2] = 6.5;
      customWeights[8] = 2.5;
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-update-weights",
            collectionId: seed.collectionId,
            command: {
              type: "deck_preset.update",
              payload: {
                id: seed.defaultPresetId,
                config: {
                  ...DEFAULT_DECK_PRESET_CONFIG,
                  fsrsWeights: customWeights,
                },
              },
            },
          },
          { actorUserId: "usr-1", now },
        ).ok,
      ).toBe(true);

      // Execute replay_history reschedule
      const res = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-resched-replay",
          collectionId: seed.collectionId,
          command: {
            type: "deck_preset.reschedule_cards",
            payload: {
              presetId: seed.defaultPresetId,
              mode: "replay_history",
            },
          },
        },
        { actorUserId: "usr-1", now },
      );
      expect(res.ok).toBe(true);
      if (!res.ok) throw new Error(res.message);
      expect(res.receipt.entityIds).toEqual(["card-r"]);

      const updatedCard = conn.db
        .select()
        .from(cards)
        .where(and(eq(cards.collectionId, seed.collectionId), eq(cards.id, "card-r")))
        .get();
      expect(updatedCard?.stability ?? 0).toBeGreaterThan(10);
      expect(updatedCard?.scheduledDays ?? 0).toBeGreaterThan(10);

      const reschedReviews = conn.db
        .select()
        .from(reviews)
        .where(and(eq(reviews.collectionId, seed.collectionId), eq(reviews.kind, "rescheduled")))
        .all();
      expect(reschedReviews).toHaveLength(1);
    } finally {
      conn.close();
    }
  });

  test("deck_preset.reschedule_cards in replay_history mode replays only post-reset history after card.reset", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    const tPre1 = Date.UTC(2026, 4, 1, 10, 0, 0);
    const tPre2 = Date.UTC(2026, 4, 15, 10, 0, 0);
    const tPre3 = Date.UTC(2026, 5, 10, 10, 0, 0);
    const tReset = Date.UTC(2026, 5, 20, 10, 0, 0);
    const tPost1 = Date.UTC(2026, 5, 24, 10, 0, 0);
    const now = Date.UTC(2026, 5, 25, 10, 0, 0);

    try {
      migrateDatabase(conn);
      const seed = setupSeededUser(conn, "usr-1", "reset-replay@openstudy.test");
      const basicType = getNoteTypeById(conn, seed.collectionId, seed.builtInNoteTypeIds.basic);
      const basicTpl = basicType?.cardTemplates[0];
      if (!basicType || !basicTpl) throw new Error("Missing Basic template");

      // Create two cards: card-reset-relearned (reviewed, reset, re-learned) and card-reset-only (reviewed, reset, still new)
      for (const [noteId, cardId, front] of [
        ["note-rr", "card-reset-relearned", "Reset and relearned"],
        ["note-ro", "card-reset-only", "Reset only"],
      ] as const) {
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
                  noteTypeId: basicType.id,
                  fields: { Front: front, Back: "Back" },
                  tags: [],
                  cards: [
                    {
                      id: cardId,
                      generationKey: basicTpl.id,
                      deckId: seed.defaultDeckId,
                    },
                  ],
                },
              },
            },
            { actorUserId: "usr-1", now: tPre1 },
          ).ok,
        ).toBe(true);
      }

      // Give both cards strong pre-reset review histories
      for (const cardId of ["card-reset-relearned", "card-reset-only"]) {
        const pre1Sched = {
          ...createInitialSchedulingState(0),
          state: "review" as const,
          stability: 14,
          difficulty: 2,
          reps: 1,
          scheduledDays: 14,
          lastReviewAt: tPre1,
          lastReviewStudyDay: "2026-05-01" as const,
          dueDay: "2026-05-15" as const,
        };
        const pre2Sched = {
          ...pre1Sched,
          stability: 45,
          reps: 2,
          scheduledDays: 26,
          lastReviewAt: tPre2,
          lastReviewStudyDay: "2026-05-15" as const,
          dueDay: "2026-06-10" as const,
        };
        const pre3Sched = {
          ...pre2Sched,
          stability: 180,
          reps: 3,
          scheduledDays: 180,
          lastReviewAt: tPre3,
          lastReviewStudyDay: "2026-06-10" as const,
          dueDay: "2026-12-07" as const,
        };

        for (const [idx, rev] of [
          {
            id: `rev-${cardId}-pre-1`,
            at: tPre1,
            day: "2026-05-01" as const,
            kind: "learn" as const,
            before: createInitialSchedulingState(0),
            after: pre1Sched,
            cardStateBefore: "new" as const,
            scheduledDaysBefore: 0,
            elapsedDays: 0,
          },
          {
            id: `rev-${cardId}-pre-2`,
            at: tPre2,
            day: "2026-05-15" as const,
            kind: "review" as const,
            before: pre1Sched,
            after: pre2Sched,
            cardStateBefore: "review" as const,
            scheduledDaysBefore: 14,
            elapsedDays: 14,
          },
          {
            id: `rev-${cardId}-pre-3`,
            at: tPre3,
            day: "2026-06-10" as const,
            kind: "review" as const,
            before: pre2Sched,
            after: pre3Sched,
            cardStateBefore: "review" as const,
            scheduledDaysBefore: 26,
            elapsedDays: 26,
          },
        ].entries()) {
          expect(
            executeCollectionCommand(
              conn,
              {
                schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
                operationId: `op-pre-${cardId}-${idx}`,
                collectionId: seed.collectionId,
                command: {
                  type: "review.record",
                  payload: {
                    id: rev.id,
                    cardId,
                    attemptId: null,
                    reviewedAt: rev.at,
                    studyDay: rev.day,
                    kind: rev.kind,
                    rating: 4,
                    durationMs: 1000,
                    cardStateBefore: rev.cardStateBefore,
                    scheduledDaysBefore: rev.scheduledDaysBefore,
                    elapsedDays: rev.elapsedDays,
                    stateBefore: {
                      scheduling: rev.before,
                      buriedSiblingIds: [],
                      addedLeechTag: false,
                    },
                    nextScheduling: rev.after,
                  },
                },
              },
              { actorUserId: "usr-1", now: rev.at },
            ).ok,
          ).toBe(true);
        }
      }

      // Reset both cards via card.reset
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-reset-both",
            collectionId: seed.collectionId,
            command: {
              type: "card.reset",
              payload: {
                cardIds: ["card-reset-relearned", "card-reset-only"],
                restoreNewPosition: false,
                resetCounts: true,
              },
            },
          },
          { actorUserId: "usr-1", now: tReset },
        ).ok,
      ).toBe(true);

      // Re-learn ONLY card-reset-relearned (cardStateBefore: "new", rating: Good -> small initial stability)
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-post-relearn",
            collectionId: seed.collectionId,
            command: {
              type: "review.record",
              payload: {
                id: "rev-post-1",
                cardId: "card-reset-relearned",
                attemptId: null,
                reviewedAt: tPost1,
                studyDay: "2026-06-24",
                kind: "learn",
                rating: 3,
                durationMs: 1000,
                cardStateBefore: "new",
                scheduledDaysBefore: 0,
                elapsedDays: 0,
                stateBefore: {
                  scheduling: createInitialSchedulingState(0),
                  buriedSiblingIds: [],
                  addedLeechTag: false,
                },
                nextScheduling: {
                  ...createInitialSchedulingState(0),
                  state: "review",
                  stability: 1.0, // intentionally different so replay_history records a change
                  difficulty: 5.0,
                  reps: 1,
                  scheduledDays: 1,
                  lastReviewAt: tPost1,
                  lastReviewStudyDay: "2026-06-24",
                  dueDay: "2026-06-25",
                },
              },
            },
          },
          { actorUserId: "usr-1", now: tPost1 },
        ).ok,
      ).toBe(true);

      // Execute replay_history reschedule
      const res = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-resched-after-reset",
          collectionId: seed.collectionId,
          command: {
            type: "deck_preset.reschedule_cards",
            payload: {
              presetId: seed.defaultPresetId,
              mode: "replay_history",
            },
          },
        },
        { actorUserId: "usr-1", now },
      );
      expect(res.ok).toBe(true);
      if (!res.ok) throw new Error(res.message);
      // Only card-reset-relearned is evaluated/updated; card-reset-only remains new and untouched
      expect(res.receipt.entityIds).toEqual(["card-reset-relearned"]);

      const relearnedCard = conn.db
        .select()
        .from(cards)
        .where(and(eq(cards.collectionId, seed.collectionId), eq(cards.id, "card-reset-relearned")))
        .get();
      // Initial Good stability (~2.31 days), NOT pre-reset >100 day stability!
      expect(relearnedCard?.stability ?? 0).toBeCloseTo(2.3065, 2);
      expect(relearnedCard?.scheduledDays ?? 0).toBeLessThanOrEqual(4);

      const resetOnlyCard = conn.db
        .select()
        .from(cards)
        .where(and(eq(cards.collectionId, seed.collectionId), eq(cards.id, "card-reset-only")))
        .get();
      expect(resetOnlyCard?.state).toBe("new");
      expect(resetOnlyCard?.stability).toBeNull();
    } finally {
      conn.close();
    }
  });
});
