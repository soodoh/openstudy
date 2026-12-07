import { expect, test } from "bun:test";
import {
  type LocalTodayActivity,
  projectTodaySummary,
  type TodayReviewActivity,
  type TodayStatsBaseline,
} from "@openstudy/domain";
import { eq } from "drizzle-orm";
import {
  type OpenStudyDatabase,
  queryTodayStatsBaseline,
  queryTodaySummary,
  resolveStatsScope,
  type StatsScope,
} from "../index";
import { reviews } from "../schema";
import {
  openStatsTestDatabase,
  STATS_NOW,
  STATS_TODAY,
  seedTodayStatsFixture,
} from "./stats-test-fixtures";

// Offline Today Summary = Instance baseline at the replica checkpoint + this device's activity.
// Each case states hand-calculated totals, then applies the same Reviews on the Instance and
// checks the online M6 Today Summary agrees.

const none: LocalTodayActivity = { added: [], undone: [] };
const science = { kind: "deck", deckId: "science" } as const;
const collection = { kind: "collection" } as const;

function baselineAt(connection: OpenStudyDatabase, collectionId: string, now = STATS_NOW) {
  const baseline = queryTodayStatsBaseline(connection, collectionId, now);
  if (!baseline) throw new Error("Expected a Today Stats baseline");
  return baseline;
}

function online(
  connection: OpenStudyDatabase,
  collectionId: string,
  scope: StatsScope,
  now = STATS_NOW,
) {
  const resolved = resolveStatsScope(connection, collectionId, scope, now);
  if (resolved.status !== "ready") throw new Error(`Expected Stats scope: ${resolved.status}`);
  return queryTodaySummary(connection, resolved);
}

/** The fixture's science subtree is Science > Biology; `cell` and `cram-only` live in Biology. */
function offline(
  baseline: TodayStatsBaseline | undefined,
  activity: LocalTodayActivity,
  scope: "collection" | "science",
  studyDay = STATS_TODAY,
  cardDecks: Record<string, string> = { cell: "biology", "cram-only": "biology", extra: "science" },
) {
  return projectTodaySummary({
    baseline,
    studyDay,
    activity,
    activeCardDecks: new Map(Object.entries(cardDecks)),
    deckIds: scope === "science" ? new Set(["science", "biology"]) : undefined,
  });
}

function review(
  overrides: Partial<TodayReviewActivity> & Pick<TodayReviewActivity, "cardId">,
): TodayReviewActivity {
  return {
    studyDay: STATS_TODAY,
    kind: "learn",
    rating: 3,
    durationMs: 2_500,
    cardStateBefore: "new",
    ...overrides,
  };
}

function recordOnInstance(
  fixture: ReturnType<typeof seedTodayStatsFixture>,
  id: string,
  activity: TodayReviewActivity,
) {
  fixture.addReviews({ id, ...activity });
}

test("baseline plus a queued Review matches the Instance after the Review syncs", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedTodayStatsFixture(connection);
  alice.addCard("extra", "science");
  const baseline = baselineAt(connection, alice.collectionId);
  const queued = review({ cardId: "extra" });

  // Fixture: learn-again, learn-hard, scheduled-good, detached-easy, cram-again (115 s).
  expect(offline(baseline, { added: [queued], undone: [] }, "collection")).toEqual({
    totalCount: 6,
    countsByKind: { learn: 3, review: 1, relearn: 1, cram: 1 },
    durationMs: 117_500,
    averageDurationMs: 117_500 / 6,
    againCount: 1,
    scheduledCount: 5,
    scheduledPassCount: 4,
    newCardsCount: 2,
  });
  // The subtree has no detached history: 109 s from Biology plus the queued Science Review.
  expect(offline(baseline, { added: [queued], undone: [] }, "science")).toEqual({
    totalCount: 5,
    countsByKind: { learn: 3, review: 1, relearn: 0, cram: 1 },
    durationMs: 111_500,
    averageDurationMs: 22_300,
    againCount: 1,
    scheduledCount: 4,
    scheduledPassCount: 3,
    newCardsCount: 2,
  });

  recordOnInstance(alice, "extra-learn", queued);
  const synced = baselineAt(connection, alice.collectionId);
  for (const scope of ["collection", "science"] as const) {
    const instance = online(
      connection,
      alice.collectionId,
      scope === "science" ? science : collection,
    );
    expect(offline(baseline, { added: [queued], undone: [] }, scope)).toEqual(instance);
    // Acknowledgement swaps the queued Review for a baseline that contains it: no double count.
    expect(offline(synced, none, scope)).toEqual(instance);
  }
});

test("Undo of a Review already in the baseline subtracts it once", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedTodayStatsFixture(connection);
  alice.addCard("extra", "science");
  const before = online(connection, alice.collectionId, collection);
  const verified = review({ cardId: "extra", rating: 1, durationMs: 7_000 });
  recordOnInstance(alice, "extra-again", verified);
  const baseline = baselineAt(connection, alice.collectionId);
  expect(offline(baseline, none, "collection").againCount).toBe(2);

  const undone = { added: [], undone: [verified] };
  expect(offline(baseline, undone, "collection")).toEqual({
    totalCount: 5,
    countsByKind: { learn: 2, review: 1, relearn: 1, cram: 1 },
    durationMs: 115_000,
    averageDurationMs: 23_000,
    againCount: 1,
    scheduledCount: 4,
    scheduledPassCount: 3,
    newCardsCount: 1,
  });
  expect(offline(baseline, undone, "collection")).toEqual(before);

  connection.db
    .update(reviews)
    .set({ undoneAt: STATS_NOW })
    .where(eq(reviews.id, "extra-again"))
    .run();
  for (const scope of ["collection", "science"] as const) {
    const instance = online(
      connection,
      alice.collectionId,
      scope === "science" ? science : collection,
    );
    expect(offline(baseline, undone, scope)).toEqual(instance);
    expect(offline(baselineAt(connection, alice.collectionId), none, scope)).toEqual(instance);
  }
});

test("New Cards stay distinct across baseline Reviews, local Reviews, and Undo", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedTodayStatsFixture(connection);
  const baseline = baselineAt(connection, alice.collectionId);
  // `cell` was already studied as new twice today (learn-again, learn-hard), then reset.
  const again = review({ cardId: "cell" });
  const learnHard = review({ cardId: "cell", rating: 2, durationMs: 5_000 });

  const rereviewed = offline(baseline, { added: [again], undone: [] }, "science");
  expect(rereviewed.newCardsCount).toBe(1);
  expect(rereviewed.countsByKind.learn).toBe(3);
  // Undoing one of two counted Reviews keeps the Card counted.
  expect(offline(baseline, { added: [], undone: [learnHard] }, "science").newCardsCount).toBe(1);

  recordOnInstance(alice, "cell-again", again);
  connection.db
    .update(reviews)
    .set({ undoneAt: STATS_NOW })
    .where(eq(reviews.id, "learn-hard"))
    .run();
  const both = { added: [again], undone: [learnHard] };
  for (const scope of ["collection", "science"] as const) {
    const instance = online(
      connection,
      alice.collectionId,
      scope === "science" ? science : collection,
    );
    expect(instance.newCardsCount).toBe(1);
    expect(offline(baseline, both, scope)).toEqual(instance);
  }
});

test("offline rollover starts the new Study Day from zero and keeps stamped Review days", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedTodayStatsFixture(connection);
  alice.addCard("extra", "science");
  const rollover = Date.UTC(2026, 6, 11, 8); // 04:00 local in New York.
  const baseline = baselineAt(connection, alice.collectionId, rollover - 1);
  const beforeRollover = review({ cardId: "extra", kind: "learn", durationMs: 3_000 });
  const afterRollover = review({
    cardId: "extra",
    studyDay: "2026-07-11",
    kind: "review",
    rating: 4,
    durationMs: 1_500,
    cardStateBefore: "learning",
  });
  const activity = { added: [beforeRollover, afterRollover], undone: [] };

  expect(offline(baseline, activity, "collection", "2026-07-11")).toEqual({
    totalCount: 1,
    countsByKind: { learn: 0, review: 1, relearn: 0, cram: 0 },
    durationMs: 1_500,
    averageDurationMs: 1_500,
    againCount: 0,
    scheduledCount: 1,
    scheduledPassCount: 1,
    newCardsCount: 0,
  });
  // The Review stamped before rollover still belongs to the earlier Study Day.
  expect(offline(baseline, activity, "collection").totalCount).toBe(6);

  recordOnInstance(alice, "before-rollover", beforeRollover);
  recordOnInstance(alice, "after-rollover", afterRollover);
  for (const scope of ["collection", "science"] as const) {
    const instance = online(
      connection,
      alice.collectionId,
      scope === "science" ? science : collection,
      rollover,
    );
    expect(offline(baseline, activity, scope, "2026-07-11")).toEqual(instance);
  }
  // Older replicas without a baseline still show this device's Reviews for today.
  expect(offline(undefined, activity, "collection", "2026-07-11").totalCount).toBe(1);
});

test("Deck totals exclude Reviews of trashed Cards while Collection totals keep them", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedTodayStatsFixture(connection);
  alice.addCard("extra", "science");
  const baseline = baselineAt(connection, alice.collectionId);
  const queued = review({ cardId: "extra" });
  alice.command({ type: "card.trash", payload: { id: "extra" } });
  const trashedDecks = { cell: "biology", "cram-only": "biology" };

  const activity = { added: [queued], undone: [] };
  expect(offline(baseline, activity, "science", STATS_TODAY, trashedDecks).totalCount).toBe(4);
  expect(offline(baseline, activity, "collection", STATS_TODAY, trashedDecks).totalCount).toBe(6);

  recordOnInstance(alice, "extra-learn", queued);
  for (const scope of ["collection", "science"] as const) {
    const instance = online(
      connection,
      alice.collectionId,
      scope === "science" ? science : collection,
    );
    expect(offline(baseline, activity, scope, STATS_TODAY, trashedDecks)).toEqual(instance);
  }
});

test("Deck totals drop baseline Reviews of a Card trashed or moved out of the Deck on this device", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedTodayStatsFixture(connection);
  alice.addDeck("history", "History");
  const baseline = baselineAt(connection, alice.collectionId);
  // `cell` has learn-again, learn-hard, scheduled-good (Biology); `cram-only` one cram (Biology).
  const local = { cell: "biology", "cram-only": "biology" };
  expect(offline(baseline, none, "science", STATS_TODAY, local).totalCount).toBe(4);

  // This device moved `cell` to Trash: only the cram Review stays in the Science subtree.
  const trashed = { "cram-only": "biology" };
  expect(offline(baseline, none, "science", STATS_TODAY, trashed)).toMatchObject({
    totalCount: 1,
    countsByKind: { learn: 0, review: 0, relearn: 0, cram: 1 },
    scheduledCount: 0,
    newCardsCount: 0,
  });
  expect(offline(baseline, none, "collection", STATS_TODAY, trashed).totalCount).toBe(5);
  alice.command({ type: "card.trash", payload: { id: "cell" } });
  for (const scope of ["collection", "science"] as const) {
    const instance = online(
      connection,
      alice.collectionId,
      scope === "science" ? science : collection,
    );
    expect(offline(baseline, none, scope, STATS_TODAY, trashed)).toEqual(instance);
  }
  alice.command({ type: "card.restore", payload: { id: "cell" } });

  // This device moved `cell` to another Deck: its Reviews follow the Card's Home Deck.
  const moved = { cell: "history", "cram-only": "biology" };
  expect(offline(baseline, none, "science", STATS_TODAY, moved).totalCount).toBe(1);
  alice.command({
    type: "card.bulk_change_home_deck",
    payload: { cardIds: ["cell"], targetDeckId: "history" },
  });
  for (const scope of ["collection", "science"] as const) {
    const instance = online(
      connection,
      alice.collectionId,
      scope === "science" ? science : collection,
    );
    expect(offline(baseline, none, scope, STATS_TODAY, moved)).toEqual(instance);
  }
});
