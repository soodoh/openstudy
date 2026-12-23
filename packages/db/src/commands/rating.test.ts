import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createInitialSchedulingState,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  type DomainCommand,
  type DomainCommandErrorCode,
  type DomainCommandResult,
  type SchedulingState,
} from "@openstudy/domain";
import {
  buildScheduleContextForCard,
  offlineCardPrecondition,
  offlineStudyRules,
  scheduleFilteredDeckReview,
  scheduleReview,
} from "@openstudy/scheduler";
import { and, eq } from "drizzle-orm";
import {
  cards,
  collections,
  commandReceipts,
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  getCollectionOverview,
  loadCardStudyDetail,
  loadCollectionStudySnapshot,
  migrateDatabase,
  noteTags,
  openDatabase,
  reviews,
  tags,
  user,
} from "../index";
import { readSyncEpoch } from "../replica-epoch";

type RatePayload = Extract<DomainCommand, { type: "review.rate" }>["payload"];

const DAY_MS = 86_400_000;
/** 2026-07-10 12:00 UTC: Study Day 2026-07-10 with the default 04:00 rollover. */
const NOW = Date.UTC(2026, 6, 10, 12, 0, 0);
const TODAY = "2026-07-10";
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function reviewScheduling(overrides: Partial<SchedulingState> = {}): SchedulingState {
  return {
    ...createInitialSchedulingState(0),
    state: "review",
    dueAt: NOW - DAY_MS,
    dueDay: TODAY,
    scheduledDays: 6,
    stability: 6,
    difficulty: 5,
    reps: 4,
    lapses: 0,
    lastReviewAt: NOW - 6 * DAY_MS,
    lastReviewStudyDay: "2026-07-04",
    ...overrides,
  };
}

/**
 * A Collection with one Basic (and reversed) Note in the default Deck: `card-front` is a
 * due review Card and `card-back` its new Sibling.
 */
function setup(front: Partial<SchedulingState> = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "openstudy-db-rating-test-"));
  tempDirs.push(dataDir);
  const conn = openDatabase({ dataDir });
  migrateDatabase(conn);
  const created = new Date(NOW - 30 * DAY_MS);
  conn.db
    .insert(user)
    .values({
      id: "user-rating",
      name: "Rater",
      email: "rater@example.com",
      emailVerified: true,
      role: "user",
      createdAt: created,
      updatedAt: created,
    })
    .run();
  const seeded = ensureUserCollectionSeeded(conn, "user-rating", {
    now: created.getTime(),
    timezone: "UTC",
  });
  const reversed = getCollectionOverview(conn, seeded.collectionId, {
    now: NOW,
  })?.noteTypes.find((noteType) => noteType.builtInKind === "basic_reversed");
  const [frontTemplate, backTemplate] = reversed?.cardTemplates ?? [];
  if (!reversed || !frontTemplate || !backTemplate) throw new Error("Expected Basic (reversed)");

  const world = {
    conn,
    collectionId: seeded.collectionId,
    defaultDeckId: seeded.defaultDeckId,
    defaultPresetId: seeded.defaultPresetId,
    run(command: DomainCommand, options: { operationId?: string; now?: number } = {}) {
      return executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: options.operationId ?? crypto.randomUUID(),
          collectionId: seeded.collectionId,
          command,
        },
        { actorUserId: "user-rating", now: options.now ?? NOW },
      );
    },
    rate(payload: Partial<RatePayload>, options: { operationId?: string; now?: number } = {}) {
      return world.run(
        {
          type: "review.rate",
          payload: {
            cardId: "card-front",
            rating: 3,
            durationMs: 4_200,
            attemptId: null,
            targetDeckId: payload.filteredDeckId ? null : seeded.defaultDeckId,
            studyEarly: false,
            filteredDeckId: null,
            ...payload,
          },
        },
        options,
      );
    },
    revision() {
      return (
        conn.db
          .select({ revision: collections.revision })
          .from(collections)
          .where(eq(collections.id, seeded.collectionId))
          .get()?.revision ?? -1
      );
    },
    card(id: string) {
      const detail = loadCardStudyDetail(conn, seeded.collectionId, id);
      if (!detail) throw new Error(`Card ${id} missing`);
      return detail.card;
    },
    reviewRows() {
      return conn.db
        .select()
        .from(reviews)
        .where(eq(reviews.collectionId, seeded.collectionId))
        .all();
    },
    /** What the scheduler decides for a rating of `card-front` at `now`, from stored state. */
    expectedSchedule(rating: 1 | 2 | 3 | 4, durationMs: number, now = NOW) {
      const snapshot = loadCollectionStudySnapshot(conn, seeded.collectionId, now);
      const detail = loadCardStudyDetail(conn, seeded.collectionId, "card-front");
      if (!snapshot || !detail) throw new Error("Expected snapshot");
      return {
        snapshot,
        detail,
        input: {
          card: detail.card,
          rating,
          durationMs,
          context: buildScheduleContextForCard(snapshot, detail.card, now),
          siblings: detail.siblings,
          noteTags: detail.note.tags,
        },
      };
    },
  };

  const note = world.run({
    type: "note.create",
    payload: {
      id: "note-rating",
      noteTypeId: reversed.id,
      fields: { Front: "Question", Back: "Answer" },
      tags: [],
      cards: [
        {
          id: "card-front",
          generationKey: frontTemplate.id,
          deckId: seeded.defaultDeckId,
          scheduling: reviewScheduling(front),
        },
        {
          id: "card-back",
          generationKey: backTemplate.id,
          deckId: seeded.defaultDeckId,
          scheduling: createInitialSchedulingState(1),
        },
      ],
    },
  });
  if (!note.ok) throw new Error(note.message);
  return world;
}

function expectOk(result: DomainCommandResult) {
  if (!result.ok) throw new Error(`${result.code}: ${result.message}`);
  return result.receipt;
}

function expectRefused(
  world: ReturnType<typeof setup>,
  result: DomainCommandResult,
  code: DomainCommandErrorCode,
  message?: string,
) {
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.code).toBe(code);
  if (message) expect(result.message).toContain(message);
  expect(world.reviewRows()).toHaveLength(0);
}

function replicaChanges(world: ReturnType<typeof setup>, operationId: string) {
  const row = world.conn.db
    .select({ json: commandReceipts.replicaChangesJson })
    .from(commandReceipts)
    .where(
      and(
        eq(commandReceipts.collectionId, world.collectionId),
        eq(commandReceipts.operationId, operationId),
      ),
    )
    .get();
  return JSON.parse(row?.json ?? "null") as {
    readonly noteIds: string[];
    readonly cardIds: string[];
    readonly tagIds: string[];
  };
}

describe("review.rate", () => {
  test("a rating in gives the scheduler's Review and Scheduling State out, with its effects", () => {
    const world = setup();
    try {
      const { input } = world.expectedSchedule(3, 200_000);
      const expected = scheduleReview(input);
      const before = world.revision();

      const receipt = expectOk(world.rate({ durationMs: 200_000 }, { operationId: "op-rate" }));

      const [reviewId, cardId] = receipt.entityIds;
      expect(cardId).toBe("card-front");
      expect(receipt.resultingRevision).toBe(before + 1);
      expect(receipt.appliedAt).toBe(NOW);
      expect(receipt.reviewRating).toEqual({
        studyDay: TODAY,
        durationMs: 60_000,
        nextScheduling: expected.nextScheduling,
        buriedSiblingIds: ["card-back"],
        leechTriggered: false,
        leechActionApplied: null,
        addedLeechTag: false,
      });
      expect(world.card("card-front").scheduling).toEqual(expected.nextScheduling);
      expect(world.card("card-back").scheduling).toMatchObject({
        buriedUntilDay: TODAY,
        buryKind: "sibling",
      });

      const [review] = world.reviewRows();
      expect(review).toMatchObject({
        id: reviewId,
        cardId: "card-front",
        attemptId: null,
        reviewedAt: NOW,
        studyDay: TODAY,
        kind: "review",
        rating: 3,
        durationMs: 60_000,
        cardStateBefore: "review",
        scheduledDaysBefore: 6,
        undoneAt: null,
      });
      expect(JSON.parse(review?.stateBeforeJson ?? "null")).toEqual(expected.stateBefore);
      expect(replicaChanges(world, "op-rate")).toMatchObject({
        noteIds: [],
        cardIds: ["card-front", "card-back"],
        tagIds: [],
      });
    } finally {
      world.conn.close();
    }
  });

  test("a lapse at the leech threshold tags the Note, suspends the Card and records both", () => {
    const world = setup({ lapses: 7 });
    try {
      const receipt = expectOk(world.rate({ rating: 1 }, { operationId: "op-leech" }));

      expect(receipt.reviewRating).toMatchObject({
        leechTriggered: true,
        leechActionApplied: "suspend",
        addedLeechTag: true,
      });
      expect(world.card("card-front").scheduling).toMatchObject({ suspended: true, lapses: 8 });
      const leech = world.conn.db
        .select({ id: tags.id })
        .from(tags)
        .where(and(eq(tags.collectionId, world.collectionId), eq(tags.nameNormalized, "leech")))
        .get();
      expect(leech).toBeDefined();
      expect(
        world.conn.db
          .select()
          .from(noteTags)
          .where(and(eq(noteTags.noteId, "note-rating"), eq(noteTags.tagId, leech?.id ?? "")))
          .all(),
      ).toHaveLength(1);
      expect(replicaChanges(world, "op-leech")).toMatchObject({
        noteIds: ["note-rating"],
        cardIds: ["card-front", "card-back"],
        tagIds: [leech?.id],
      });

      const [reviewId = ""] = receipt.entityIds;
      expectOk(
        world.run({ type: "review.undo", payload: { reviewId } }, { operationId: "op-undo" }),
      );
      // A Tag-only Note edit, so later offline changes don't treat the Note's fields as changed.
      expect(replicaChanges(world, "op-undo")).toMatchObject({
        noteIds: ["note-rating"],
        cardIds: ["card-front", "card-back"],
        tagIds: [],
        noteEdits: [{ id: "note-rating", fields: [], tagKeys: ["leech"], tagsOnly: true }],
      });
    } finally {
      world.conn.close();
    }
  });

  test("the Study Day and Deck rules resolve at the command's time", () => {
    const world = setup();
    try {
      // 04:00 UTC on 2026-07-11 is the first instant of that Study Day.
      const afterRollover = Date.UTC(2026, 6, 11, 4, 0, 0);
      const { input } = world.expectedSchedule(3, 1_000, afterRollover);
      const expected = scheduleReview(input);

      const receipt = expectOk(world.rate({ durationMs: 1_000 }, { now: afterRollover }));

      expect(receipt.reviewRating?.studyDay).toBe("2026-07-11");
      expect(receipt.reviewRating?.nextScheduling).toEqual(expected.nextScheduling);
      expect(world.reviewRows()[0]).toMatchObject({
        reviewedAt: afterRollover,
        studyDay: "2026-07-11",
      });
    } finally {
      world.conn.close();
    }
  });

  describe("a Filtered Deck target", () => {
    function buildFilteredDeck(world: ReturnType<typeof setup>, id: string, reschedule: boolean) {
      expectOk(
        world.run({
          type: "filtered_deck.create",
          payload: {
            id,
            name: id,
            filters: [{ search: "is:review", limit: 10, order: "order_due" }],
            reschedule,
            buildNow: true,
          },
        }),
      );
      expect(world.card("card-front").scheduling.filteredDeckId).toBe(id);
    }

    test("reschedule mode schedules a regular Review through the Filtered Deck scheduler", () => {
      const world = setup();
      try {
        buildFilteredDeck(world, "fd-reschedule", true);
        const { snapshot, input } = world.expectedSchedule(3, 1_000);
        const filteredDeck = snapshot.filteredDecks.find(({ id }) => id === "fd-reschedule");
        if (!filteredDeck) throw new Error("Expected Filtered Deck");
        const expected = scheduleFilteredDeckReview({ ...input, filteredDeck });

        const receipt = expectOk(
          world.rate({ durationMs: 1_000, filteredDeckId: "fd-reschedule" }),
        );

        expect(receipt.reviewRating?.nextScheduling).toEqual(expected.nextScheduling);
        expect(world.reviewRows()[0]?.kind).toBe("review");
      } finally {
        world.conn.close();
      }
    });

    test("a Card that is not due in its Home Deck can still be rated inside the Filtered Deck", () => {
      const world = setup({ dueAt: NOW + 3 * DAY_MS, dueDay: "2026-07-13" });
      try {
        buildFilteredDeck(world, "fd-early", true);
        expectRefused(world, world.rate({}), "INVARIANT_VIOLATION", "Filtered Deck");
        expectOk(world.rate({ filteredDeckId: "fd-early" }));
        expect(world.reviewRows()).toHaveLength(1);
      } finally {
        world.conn.close();
      }
    });

    test("cram mode records a cram Review", () => {
      const world = setup();
      try {
        buildFilteredDeck(world, "fd-cram", false);
        expectOk(world.rate({ filteredDeckId: "fd-cram" }));
        expect(world.reviewRows()[0]?.kind).toBe("cram");
        expect(world.card("card-front").scheduling.filteredDeckId).toBe("fd-cram");
      } finally {
        world.conn.close();
      }
    });

    test("membership is checked both ways, and a missing target is not found", () => {
      const world = setup();
      try {
        expectRefused(
          world,
          world.rate({ filteredDeckId: "fd-missing" }),
          "ENTITY_NOT_FOUND",
          'Filtered Deck "fd-missing" not found.',
        );
        buildFilteredDeck(world, "fd-holder", true);
        expectOk(
          world.run({
            type: "filtered_deck.create",
            payload: {
              id: "fd-empty",
              name: "Empty",
              filters: [{ search: "nothing-matches-this", limit: 10, order: "order_due" }],
              reschedule: true,
            },
          }),
        );
        const revision = world.revision();
        expectRefused(
          world,
          world.rate({ filteredDeckId: "fd-empty" }),
          "INVARIANT_VIOLATION",
          "not currently in this Filtered Deck",
        );
        expectRefused(
          world,
          world.rate({ filteredDeckId: null }),
          "INVARIANT_VIOLATION",
          "currently in a Filtered Deck",
        );
        expect(world.revision()).toBe(revision);
      } finally {
        world.conn.close();
      }
    });
  });

  test("refusals write nothing and keep the revision", () => {
    const world = setup();
    try {
      expectOk(
        world.run({
          type: "attempt.create",
          payload: {
            id: "attempt-back",
            cardId: "card-back",
            seed: "seed",
            submittedAnswer: "Answer",
            gradingResult: { passed: true, expected: "Answer", submitted: "Answer" },
          },
        }),
      );
      const revision = world.revision();
      const refused = (
        payload: Partial<RatePayload>,
        code: DomainCommandErrorCode,
        message: string,
      ) => {
        expectRefused(world, world.rate(payload), code, message);
        expect(world.revision()).toBe(revision);
      };

      refused({ cardId: "card-missing" }, "ENTITY_NOT_FOUND", 'Card "card-missing" not found.');
      refused(
        { attemptId: "attempt-back" },
        "INVARIANT_VIOLATION",
        'Attempt "attempt-back" does not belong to Card "card-front".',
      );

      world.conn.db
        .update(cards)
        .set({ buriedUntilDay: TODAY, buryKind: "manual" })
        .where(eq(cards.id, "card-front"))
        .run();
      refused({}, "INVARIANT_VIOLATION", "Cannot rate a buried Card.");

      world.conn.db
        .update(cards)
        .set({ buriedUntilDay: null, buryKind: null, suspended: true })
        .where(eq(cards.id, "card-front"))
        .run();
      refused({}, "INVARIANT_VIOLATION", "Cannot rate a suspended Card.");

      world.conn.db
        .update(cards)
        .set({ suspended: false, trashedAt: NOW - 1 })
        .where(eq(cards.id, "card-front"))
        .run();
      refused({}, "INVARIANT_VIOLATION", "Cannot rate a trashed Card.");
    } finally {
      world.conn.close();
    }
  });

  test("a retry with the same operation ID replays the rating; a different rating conflicts", () => {
    const world = setup();
    try {
      const first = expectOk(world.rate({}, { operationId: "op-retry" }));
      const retry = expectOk(world.rate({}, { operationId: "op-retry", now: NOW + 5_000 }));

      expect(retry.replayed).toBe(true);
      expect(retry.entityIds).toEqual(first.entityIds);
      expect(retry.reviewRating).toEqual(first.reviewRating);
      expect(retry.resultingRevision).toBe(first.resultingRevision);
      expect(world.revision()).toBe(first.resultingRevision);
      expect(world.reviewRows()).toHaveLength(1);

      const conflict = world.rate({ rating: 1 }, { operationId: "op-retry" });
      expect(conflict.ok).toBe(false);
      if (!conflict.ok) expect(conflict.code).toBe("IDEMPOTENCY_CONFLICT");
    } finally {
      world.conn.close();
    }
  });

  test("a client cannot supply the outcome: nextScheduling or reviewedAt is an invalid command", () => {
    const world = setup();
    try {
      const injected = {
        cardId: "card-front",
        rating: 4,
        durationMs: 0,
        attemptId: null,
        targetDeckId: world.defaultDeckId,
        studyEarly: false,
        filteredDeckId: null,
        nextScheduling: reviewScheduling({ dueDay: "2099-01-01", scheduledDays: 26_000 }),
        reviewedAt: NOW - 30 * DAY_MS,
      } as unknown as RatePayload;
      const before = world.card("card-front").scheduling;

      expectRefused(
        world,
        world.run({ type: "review.rate", payload: injected }),
        "INVALID_COMMAND",
        "command.payload.nextScheduling",
      );
      expect(world.card("card-front").scheduling).toEqual(before);
    } finally {
      world.conn.close();
    }
  });
});

/**
 * Rating Admission: online and offline ratings of a Home Deck Card both need the Study Queue
 * for the target Deck to offer the Card at the answer time.
 */
describe("Rating Admission", () => {
  const HOUR_MS = 3_600_000;
  const notYetDue = { dueAt: NOW + 3 * DAY_MS, dueDay: "2026-07-13" };
  /** An intraday learning Card due in an hour: outside the 20 minute learn-ahead window. */
  const waitingLearning = {
    state: "learning",
    dueAt: NOW + HOUR_MS,
    dueDay: TODAY,
    scheduledDays: 0,
    lastReviewAt: NOW - 5 * 60_000,
    lastReviewStudyDay: TODAY,
  } satisfies Partial<SchedulingState>;

  interface Attempt {
    readonly targetDeckId?: string;
    readonly studyEarly?: boolean;
  }

  function rateOnline(world: ReturnType<typeof setup>, attempt: Attempt) {
    return world.rate({
      targetDeckId: attempt.targetDeckId ?? world.defaultDeckId,
      studyEarly: attempt.studyEarly ?? false,
    });
  }

  function rateOffline(world: ReturnType<typeof setup>, attempt: Attempt) {
    const targetDeckId = attempt.targetDeckId ?? world.defaultDeckId;
    const snapshot = loadCollectionStudySnapshot(world.conn, world.collectionId, NOW);
    const detail = loadCardStudyDetail(world.conn, world.collectionId, "card-front");
    if (!snapshot || !detail) throw new Error("Expected snapshot");
    const { card } = detail;
    const context = buildScheduleContextForCard(snapshot, card, NOW);
    const baseRevision = world.revision();
    const { buriedSiblingIds } = scheduleReview({
      card,
      rating: 3,
      durationMs: 4_200,
      context,
      siblings: detail.siblings,
      noteTags: detail.note.tags,
    });
    return executeCollectionCommand(
      world.conn,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: crypto.randomUUID(),
        collectionId: world.collectionId,
        baseRevision,
        command: {
          type: "review.offline_rate",
          payload: {
            id: crypto.randomUUID(),
            cardId: card.id,
            targetDeckId,
            reviewedAt: NOW,
            studyDay: snapshot.studyDay,
            rating: 3,
            durationMs: 4_200,
            studyEarly: attempt.studyEarly ?? false,
            before: offlineCardPrecondition(card),
            rules: offlineStudyRules(snapshot, card, targetDeckId, context),
            buriedSiblingIds,
            dependsOn: [],
          },
        },
      },
      {
        actorUserId: "user-rating",
        now: NOW,
        offlineSyncEpoch: readSyncEpoch(world.conn, world.collectionId),
      },
    );
  }

  const paths = [
    { name: "review.rate", rate: rateOnline, refusal: "CARD_NOT_ELIGIBLE" },
    { name: "review.offline_rate", rate: rateOffline, refusal: "OFFLINE_REVIEW_CONFLICT" },
  ] as const;

  for (const path of paths) {
    describe(path.name, () => {
      test("admits a due Card in the target Deck", () => {
        const world = setup();
        try {
          expectOk(path.rate(world, {}));
          expect(world.reviewRows()).toHaveLength(1);
        } finally {
          world.conn.close();
        }
      });

      test("refuses a review Card that is not yet due, and writes nothing", () => {
        const world = setup(notYetDue);
        try {
          const before = world.card("card-front").scheduling;
          const revision = world.revision();
          expectRefused(world, path.rate(world, {}), path.refusal);
          expect(world.revision()).toBe(revision);
          expect(world.card("card-front").scheduling).toEqual(before);
        } finally {
          world.conn.close();
        }
      });

      test("refuses a Card outside the target Deck's subtree", () => {
        const world = setup();
        try {
          expectOk(
            world.run({
              type: "deck.create",
              payload: {
                id: "deck-other",
                parentDeckId: null,
                name: "Other",
                presetId: world.defaultPresetId,
              },
            }),
          );
          const revision = world.revision();
          expectRefused(world, path.rate(world, { targetDeckId: "deck-other" }), path.refusal);
          expect(world.revision()).toBe(revision);
        } finally {
          world.conn.close();
        }
      });

      test("admits a waiting learning Card only when studying early", () => {
        const world = setup(waitingLearning);
        try {
          expectRefused(world, path.rate(world, { studyEarly: false }), path.refusal);
          expectOk(path.rate(world, { studyEarly: true }));
          expect(world.reviewRows()).toHaveLength(1);
        } finally {
          world.conn.close();
        }
      });
    });
  }

  test("a refused online rating explains itself", () => {
    const world = setup(notYetDue);
    try {
      expectRefused(world, rateOnline(world, {}), "CARD_NOT_ELIGIBLE", "no longer due");
    } finally {
      world.conn.close();
    }
  });
});
