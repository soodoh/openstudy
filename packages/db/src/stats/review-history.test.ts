import { expect, test } from "bun:test";
import type { HistoricalStatsWindow } from "@openstudy/domain";
import { resolveHistoricalStatsWindow } from "./historical-window";
import { queryReviewHistory } from "./review-history";
import { resolveStatsScope, type StatsScope } from "./scope";
import {
  openStatsTestDatabase,
  STATS_NOW,
  seedStatsTestCollection,
  seedTodayStatsFixture,
} from "./stats-test-fixtures";

function history(
  connection: Parameters<typeof queryReviewHistory>[0],
  collectionId: string,
  preset: HistoricalStatsWindow,
  scope: StatsScope = { kind: "collection" },
) {
  const resolvedScope = resolveStatsScope(connection, collectionId, scope, STATS_NOW);
  if (resolvedScope.status !== "ready") throw new Error("Expected a resolved Stats scope");
  const window = resolveHistoricalStatsWindow(connection, resolvedScope, preset);
  return queryReviewHistory(connection, resolvedScope, window);
}

function activeBuckets(buckets: ReturnType<typeof history>) {
  return buckets.filter(({ counts }) => Object.values(counts).some((count) => count > 0));
}

function learnBucket(startDay: string, endDay = startDay, count = 1) {
  return {
    startDay,
    endDay,
    counts: { learn: count, young: 0, mature: 0, unknown: 0, relearn: 0, cram: 0 },
    durationMs: { learn: 1_000 * count, young: 0, mature: 0, unknown: 0, relearn: 0, cram: 0 },
  };
}

test("Review Counts and Time stacks stored activity within the inclusive 30 Study Days", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedTodayStatsFixture(connection);
  alice.addReviews(
    {
      id: "mature",
      cardId: "cell",
      kind: "review",
      rating: 3,
      scheduledDaysBefore: 21,
      durationMs: 8_000,
    },
    { id: "first-day", kind: "learn", rating: 3, studyDay: "2026-06-11" },
    { id: "before-window", kind: "learn", rating: 3, studyDay: "2026-06-10" },
    { id: "after-today", kind: "learn", rating: 3, studyDay: "2026-07-11" },
  );

  const buckets = history(connection, alice.collectionId, "1m");
  expect(buckets).toHaveLength(30);
  expect(activeBuckets(buckets)).toEqual([
    learnBucket("2026-06-11"),
    // Old Review with no interval: keep the activity, without calling it Young or Mature.
    {
      startDay: "2026-07-09",
      endDay: "2026-07-09",
      counts: { learn: 0, young: 0, mature: 0, unknown: 1, relearn: 0, cram: 0 },
      durationMs: { learn: 0, young: 0, mature: 0, unknown: 1_000, relearn: 0, cram: 0 },
    },
    // The current Cell Card is New; its historical Review intervals were 20 and 21 days.
    {
      startDay: "2026-07-10",
      endDay: "2026-07-10",
      counts: { learn: 2, young: 1, mature: 1, unknown: 0, relearn: 1, cram: 1 },
      durationMs: {
        learn: 95_000,
        young: 10_000,
        mature: 8_000,
        unknown: 0,
        relearn: 6_000,
        cram: 4_000,
      },
    },
  ]);
});

test("3m includes 90 daily buckets and keeps empty windows distinct from All time without retained activity", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedStatsTestCollection(connection);
  alice.addReviews(
    { id: "first", kind: "learn", studyDay: "2026-04-12" },
    { id: "too-old", kind: "learn", studyDay: "2026-04-11" },
    { id: "last", kind: "learn", studyDay: "2026-07-10" },
  );
  const daily = history(connection, alice.collectionId, "3m");
  expect(daily).toHaveLength(90);
  expect(activeBuckets(daily)).toEqual([learnBucket("2026-04-12"), learnBucket("2026-07-10")]);
  const emptyScope = { kind: "search", query: "tag:no-match" } as const;
  const empty = history(connection, alice.collectionId, "3m", emptyScope);
  expect(empty).toHaveLength(90);
  expect(activeBuckets(empty)).toEqual([]);
  expect(history(connection, alice.collectionId, "all", emptyScope)).toEqual([]);
});

test("1y uses Monday-start weeks clipped to its 365 Study Days, including both boundary dates", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedStatsTestCollection(connection);
  alice.addReviews(
    { id: "too-old", kind: "learn", studyDay: "2025-07-10" },
    { id: "first", kind: "learn", studyDay: "2025-07-11" },
    { id: "sunday", kind: "learn", studyDay: "2025-07-13" },
    { id: "monday", kind: "learn", studyDay: "2025-07-14" },
    { id: "last", kind: "learn", studyDay: "2026-07-10" },
    { id: "future", kind: "learn", studyDay: "2026-07-11" },
  );
  const weekly = history(connection, alice.collectionId, "1y");
  expect(weekly).toHaveLength(53);
  expect(activeBuckets(weekly)).toEqual([
    learnBucket("2025-07-11", "2025-07-13", 2),
    learnBucket("2025-07-14", "2025-07-20"),
    learnBucket("2026-07-06", "2026-07-10"),
  ]);
});

test("All time uses the inclusive span of eligible scoped Reviews through today to choose weeks or months", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedStatsTestCollection(connection);
  alice.addDeck("root", "Root");
  alice.addDeck("child", "Child", "root");
  alice.addCard("live", "child", ["kept"]);
  alice.addReviews(
    { id: "detached", kind: "learn", studyDay: "2025-07-11" },
    { id: "attached", cardId: "live", kind: "learn", studyDay: "2025-07-12" },
    { id: "july", cardId: "live", kind: "learn", studyDay: "2025-07-31" },
    { id: "august", cardId: "live", kind: "learn", studyDay: "2025-08-01" },
    { id: "today", cardId: "live", kind: "learn", studyDay: "2026-07-10" },
    { id: "manual", cardId: "live", kind: "manual", studyDay: "2020-01-01" },
    { id: "undone", cardId: "live", kind: "learn", studyDay: "2020-01-01", undoneAt: STATS_NOW },
    { id: "future", cardId: "live", kind: "learn", studyDay: "2026-07-11" },
  );
  const monthly = history(connection, alice.collectionId, "all");
  expect(monthly).toHaveLength(13);
  expect(activeBuckets(monthly)).toEqual([
    learnBucket("2025-07-11", "2025-07-31", 3),
    learnBucket("2025-08-01", "2025-08-31"),
    learnBucket("2026-07-01", "2026-07-10"),
  ]);
  const weekly = history(connection, alice.collectionId, "all", { kind: "deck", deckId: "root" });
  expect(activeBuckets(weekly)).toEqual([
    learnBucket("2025-07-12", "2025-07-13"),
    learnBucket("2025-07-28", "2025-08-03", 2),
    learnBucket("2026-07-06", "2026-07-10"),
  ]);
  expect(
    history(connection, alice.collectionId, "all", { kind: "search", query: "tag:kept" }),
  ).toEqual(weekly);
  alice.command({ type: "card.trash", payload: { id: "live" } });
  expect(history(connection, alice.collectionId, "all", { kind: "deck", deckId: "root" })).toEqual(
    [],
  );
  expect(history(connection, alice.collectionId, "all")).toEqual(monthly);
});
