import { expect, test } from "bun:test";
import { createInitialSchedulingState } from "@openstudy/domain";
import { queryCalendarHeatmap } from "./calendar-heatmap";
import { resolveStatsScope, type StatsScope } from "./scope";
import { openStatsTestDatabase, STATS_NOW, seedStatsTestCollection } from "./stats-test-fixtures";

function heatmap(
  connection: Parameters<typeof queryCalendarHeatmap>[0],
  collectionId: string,
  scope: StatsScope,
  now: number,
  year?: number,
) {
  const resolved = resolveStatsScope(connection, collectionId, scope, now);
  if (resolved.status !== "ready")
    throw new Error(`Expected a resolved Stats scope: ${resolved.status}`);
  return queryCalendarHeatmap(connection, resolved, year);
}

const collection = { kind: "collection" } as const;

test("Calendar Heatmap groups eligible Reviews by stored Study Day and ranks nonzero counts in the visible year", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedStatsTestCollection(connection);
  const bob = seedStatsTestCollection(connection, "bob");
  bob.addReviews({ id: "bob-review", kind: "review", studyDay: "2025-01-01" });
  for (const count of [1, 2, 3, 4]) {
    const studyDay = `2025-01-0${count}`;
    alice.addReviews(
      ...Array.from({ length: count }, (_, i) => ({
        id: `${studyDay}-${i}`,
        studyDay,
        kind: "cram" as const,
        durationMs: 1_200,
        stateBeforeJson: "not a Review snapshot",
      })),
    );
  }
  alice.addReviews(
    { id: "same-count", kind: "review", studyDay: "2025-12-31" },
    { id: "undone", kind: "review", studyDay: "2025-12-31", undoneAt: STATS_NOW },
    { id: "manual", kind: "manual", studyDay: "2025-01-01" },
    { id: "rescheduled", kind: "rescheduled", studyDay: "2025-01-02" },
    { id: "today", kind: "learn" },
    { id: "future-stamp", kind: "review", studyDay: "2026-07-11" },
  );

  expect(heatmap(connection, alice.collectionId, collection, STATS_NOW, 2025)).toMatchObject({
    year: 2025,
    firstDay: "2025-01-01",
    lastDay: "2025-12-31",
    activeDays: [
      { studyDay: "2025-01-01", reviewCount: 1, durationMs: 1_200, level: 1 },
      { studyDay: "2025-01-02", reviewCount: 2, durationMs: 2_400, level: 2 },
      { studyDay: "2025-01-03", reviewCount: 3, durationMs: 3_600, level: 3 },
      { studyDay: "2025-01-04", reviewCount: 4, durationMs: 4_800, level: 4 },
      { studyDay: "2025-12-31", reviewCount: 1, durationMs: 1_000, level: 1 },
    ],
    dailyAverage: 11 / 365,
  });
  expect(heatmap(connection, alice.collectionId, collection, STATS_NOW)).toMatchObject({
    year: 2026,
    firstDay: "2026-01-01",
    lastDay: "2026-07-10",
    activeDays: [{ studyDay: "2026-07-10", reviewCount: 1, durationMs: 1_000, level: 1 }],
    dailyAverage: 1 / 191,
  });
});

test("Calendar Heatmap streaks cross years, follow scoped history, and react to Undo without rebucketing", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedStatsTestCollection(connection);
  alice.addDeck("science", "Science");
  alice.addDeck("biology", "Biology", "science");
  alice.addCard("cell", "biology", ["science"]);
  alice.addReviews(
    { id: "cram", cardId: "cell", kind: "cram", studyDay: "2025-12-30" },
    { id: "detached", kind: "review", studyDay: "2025-12-31" },
  );
  const now = Date.UTC(2026, 0, 2, 5, 30); // Jan 1 Study Day in New York before 04:00.
  const science = { kind: "deck", deckId: "science" } as const;
  const search = { kind: "search", query: "tag:science" } as const;

  expect(heatmap(connection, alice.collectionId, collection, now)).toMatchObject({
    lastDay: "2026-01-01",
    activeDays: [],
    currentStreak: 2,
    longestStreak: 2,
  });
  for (const scope of [science, search]) {
    expect(heatmap(connection, alice.collectionId, scope, now, 2025)).toMatchObject({
      activeDays: [expect.objectContaining({ studyDay: "2025-12-30", reviewCount: 1 })],
      currentStreak: 0,
      longestStreak: 1,
    });
  }

  const scheduling = createInitialSchedulingState(0);
  alice.command({
    type: "review.record",
    payload: {
      id: "first-today",
      cardId: "cell",
      attemptId: null,
      reviewedAt: now,
      studyDay: "2026-01-01",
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
        dueDay: "2026-01-03",
        lastReviewAt: now,
        lastReviewStudyDay: "2026-01-01",
      },
    },
  });
  expect(heatmap(connection, alice.collectionId, collection, now, 2025)).toMatchObject({
    currentStreak: 3,
    longestStreak: 3,
  });
  alice.command({
    type: "collection.update_preferences",
    payload: { timezone: "Asia/Tokyo", dayRolloverHour: 0 },
  });
  expect(heatmap(connection, alice.collectionId, collection, now)).toMatchObject({
    lastDay: "2026-01-02",
    activeDays: [{ studyDay: "2026-01-01", reviewCount: 1, durationMs: 2500, level: 1 }],
    currentStreak: 3,
  });
  alice.command({ type: "review.undo", payload: { reviewId: "first-today" } });
  expect(heatmap(connection, alice.collectionId, collection, now)).toMatchObject({
    activeDays: [],
    currentStreak: 0,
    longestStreak: 2,
  });
});
