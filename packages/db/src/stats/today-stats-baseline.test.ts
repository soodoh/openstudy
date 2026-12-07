import { expect, test } from "bun:test";
import { createInitialSchedulingState } from "@openstudy/domain";
import {
  type OpenStudyDatabase,
  queryCalendarHeatmap,
  queryTodayStatsBaseline,
  queryTodaySummary,
  resolveStatsScope,
  type StatsScope,
  type TodayStatsBaseline,
} from "../index";
import {
  openStatsTestDatabase,
  STATS_NOW,
  STATS_TODAY,
  seedStatsTestCollection,
  seedTodayStatsFixture,
} from "./stats-test-fixtures";

const collectionScope = { kind: "collection" } as const;

function readBaseline(connection: OpenStudyDatabase, collectionId: string, now = STATS_NOW) {
  const baseline = queryTodayStatsBaseline(connection, collectionId, now);
  if (!baseline) throw new Error("Expected a Today Stats baseline");
  return baseline;
}

function onlineStats(
  connection: OpenStudyDatabase,
  collectionId: string,
  scope: StatsScope = collectionScope,
  now = STATS_NOW,
) {
  const resolved = resolveStatsScope(connection, collectionId, scope, now);
  if (resolved.status !== "ready") throw new Error(`Expected Stats scope: ${resolved.status}`);
  return {
    today: queryTodaySummary(connection, resolved),
    currentStreak: queryCalendarHeatmap(connection, resolved).currentStreak,
  };
}

function expectCollectionParity(
  connection: OpenStudyDatabase,
  collectionId: string,
  baseline: TodayStatsBaseline,
  now = STATS_NOW,
) {
  const { today, currentStreak } = onlineStats(connection, collectionId, collectionScope, now);
  const { collection } = baseline;
  const totalCount = Object.values(collection.countsByKind).reduce((sum, count) => sum + count, 0);
  expect(today).toEqual({
    ...collection,
    totalCount,
    averageDurationMs: totalCount > 0 ? collection.durationMs / totalCount : null,
  });
  expect(currentStreak).toBe(baseline.streakBeforeToday + Number(totalCount > 0));
}

test("Today Stats baseline has compact Collection and Home Deck counters with separate scheduled pass evidence", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedTodayStatsFixture(connection);
  alice.addCard("direct", "science");
  alice.addReviews(
    { id: "ungraded", cardId: "direct", kind: "review", rating: null },
    { id: "cram-easy", cardId: "cram-only", kind: "cram", rating: 4, durationMs: 4_000 },
    { id: "previous-cram", kind: "cram", studyDay: "2026-07-08" },
    { id: "gap-manual", kind: "manual", studyDay: "2026-07-07" },
    { id: "older", kind: "review", studyDay: "2026-07-06" },
  );
  const bob = seedStatsTestCollection(connection, "bob");
  bob.addCard("bob-card");
  bob.addReviews({ id: "bob-learn", cardId: "bob-card", kind: "learn", rating: 3 });

  const baseline = readBaseline(connection, alice.collectionId);
  expect(baseline).toEqual({
    currentStudyDay: STATS_TODAY,
    collection: {
      countsByKind: { learn: 2, review: 2, relearn: 1, cram: 2 },
      durationMs: 120_000,
      againCount: 1,
      scheduledCount: 5,
      scheduledPassCount: 3,
      newCardsCount: 1,
    },
    byHomeDeck: {
      science: {
        countsByKind: { learn: 0, review: 1, relearn: 0, cram: 0 },
        durationMs: 1_000,
        againCount: 0,
        scheduledCount: 1,
        scheduledPassCount: 0,
        newCardsCount: 0,
      },
      biology: {
        countsByKind: { learn: 2, review: 1, relearn: 0, cram: 2 },
        durationMs: 113_000,
        againCount: 1,
        scheduledCount: 3,
        scheduledPassCount: 2,
        newCardsCount: 1,
      },
    },
    // The same Reviews per active Card, so a replica can follow a local Trash or Home Deck move.
    byCard: {
      direct: {
        countsByKind: { learn: 0, review: 1, relearn: 0, cram: 0 },
        durationMs: 1_000,
        againCount: 0,
        scheduledCount: 1,
        scheduledPassCount: 0,
        newCardsCount: 0,
      },
      cell: {
        countsByKind: { learn: 2, review: 1, relearn: 0, cram: 0 },
        durationMs: 105_000,
        againCount: 1,
        scheduledCount: 3,
        scheduledPassCount: 2,
        newCardsCount: 1,
      },
      "cram-only": {
        countsByKind: { learn: 0, review: 0, relearn: 0, cram: 2 },
        durationMs: 8_000,
        againCount: 0,
        scheduledCount: 0,
        scheduledPassCount: 0,
        newCardsCount: 0,
      },
    },
    // Two scheduled new-state Reviews of `cell`; cram, detached, and manual rows never dedupe.
    newCardReviewCounts: { cell: 2 },
    streakBeforeToday: 2,
    studiedYesterday: true,
  });
  expectCollectionParity(connection, alice.collectionId, baseline);

  const subtree = onlineStats(connection, alice.collectionId, { kind: "deck", deckId: "science" });
  const { science, biology } = baseline.byHomeDeck;
  if (!science || !biology) throw new Error("Expected both Home Decks in the subtree");
  expect(subtree.today).toEqual({
    totalCount: 6,
    countsByKind: { learn: 2, review: 2, relearn: 0, cram: 2 },
    durationMs: science.durationMs + biology.durationMs,
    averageDurationMs: 19_000,
    againCount: science.againCount + biology.againCount,
    scheduledCount: science.scheduledCount + biology.scheduledCount,
    scheduledPassCount: science.scheduledPassCount + biology.scheduledPassCount,
    newCardsCount: science.newCardsCount + biology.newCardsCount,
  });
  expect(readBaseline(connection, bob.collectionId)).toMatchObject({
    collection: { countsByKind: { learn: 1, review: 0, relearn: 0, cram: 0 } },
    streakBeforeToday: 0,
    studiedYesterday: false,
  });
});

test("Today Stats baseline reflects Undo, Home Deck moves, Trash, and completed purge on read", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedTodayStatsFixture(connection);
  const { collectionId, defaultDeckId } = alice;
  const initial = readBaseline(connection, collectionId);
  alice.addCard("extra", defaultDeckId);
  const scheduling = createInitialSchedulingState(0);
  alice.command({
    type: "review.record",
    payload: {
      id: "extra-learn",
      cardId: "extra",
      attemptId: null,
      reviewedAt: STATS_NOW,
      studyDay: STATS_TODAY,
      kind: "learn",
      rating: 3,
      durationMs: 2500,
      cardStateBefore: "new",
      scheduledDaysBefore: null,
      elapsedDays: null,
      stateBefore: { scheduling, buriedSiblingIds: [], addedLeechTag: false },
      nextScheduling: {
        ...scheduling,
        state: "review",
        dueDay: "2026-07-13",
        lastReviewAt: STATS_NOW,
        lastReviewStudyDay: STATS_TODAY,
      },
    },
  });
  const recorded = readBaseline(connection, collectionId);
  expect(recorded.collection.newCardsCount).toBe(2);
  expect(recorded.newCardReviewCounts).toEqual({ cell: 2, extra: 1 });
  expect(recorded.byHomeDeck[defaultDeckId]?.scheduledPassCount).toBe(1);
  alice.command({ type: "review.undo", payload: { reviewId: "extra-learn" } });
  expect(readBaseline(connection, collectionId)).toEqual(initial);

  alice.command({
    type: "card.bulk_change_home_deck",
    payload: { cardIds: ["cell"], targetDeckId: defaultDeckId },
  });
  const moved = readBaseline(connection, collectionId);
  expect(moved.collection).toEqual(initial.collection);
  expect(moved.byHomeDeck).toEqual({
    [defaultDeckId]: {
      countsByKind: { learn: 2, review: 1, relearn: 0, cram: 0 },
      durationMs: 105_000,
      againCount: 1,
      scheduledCount: 3,
      scheduledPassCount: 2,
      newCardsCount: 1,
    },
    biology: {
      countsByKind: { learn: 0, review: 0, relearn: 0, cram: 1 },
      durationMs: 4_000,
      againCount: 0,
      scheduledCount: 0,
      scheduledPassCount: 0,
      newCardsCount: 0,
    },
  });

  alice.command({ type: "card.trash", payload: { id: "cell" } });
  const trashed = readBaseline(connection, collectionId);
  const { biology } = moved.byHomeDeck;
  const cramOnly = moved.byCard?.["cram-only"];
  if (!biology || !cramOnly) throw new Error("Expected the Cram Reviews in their Home Deck");
  // A trashed Card cannot be studied or undone offline, so it needs no reconciliation entry.
  expect(trashed).toEqual({
    ...moved,
    byHomeDeck: { biology },
    byCard: { "cram-only": cramOnly },
    newCardReviewCounts: {},
  });
  alice.command({ type: "trash.purge_items", payload: { cardIds: ["cell"] } });
  const purged = readBaseline(connection, collectionId);
  expect(purged).toEqual(trashed);
  expectCollectionParity(connection, collectionId, purged);
});

test("Today Stats baseline changes at Study Day rollover without re-stamping Reviews", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const { collectionId } = seedTodayStatsFixture(connection);
  const rollover = Date.UTC(2026, 6, 11, 8); // 04:00 local in New York.
  const before = readBaseline(connection, collectionId, rollover - 1);
  expect(before.currentStudyDay).toBe(STATS_TODAY);
  expect(before.collection.durationMs).toBe(115_000);
  expect(before.streakBeforeToday).toBe(1);
  expectCollectionParity(connection, collectionId, before, rollover - 1);

  const after = readBaseline(connection, collectionId, rollover);
  expect(after).toEqual({
    currentStudyDay: "2026-07-11",
    collection: {
      countsByKind: { learn: 0, review: 0, relearn: 0, cram: 0 },
      durationMs: 0,
      againCount: 0,
      scheduledCount: 0,
      scheduledPassCount: 0,
      newCardsCount: 0,
    },
    byHomeDeck: {},
    byCard: {},
    newCardReviewCounts: {},
    streakBeforeToday: 2,
    studiedYesterday: true,
  });
  expectCollectionParity(connection, collectionId, after, rollover);
  expect(queryTodayStatsBaseline(connection, "missing-collection", rollover)).toBeNull();
});
