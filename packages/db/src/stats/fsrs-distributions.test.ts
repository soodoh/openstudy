import { expect, test } from "bun:test";
import { DEFAULT_DECK_PRESET_CONFIG } from "@openstudy/domain";
import { eq } from "drizzle-orm";
import { cards } from "../schema";
import { queryFsrsDistributions } from "./fsrs-distributions";
import { resolveStatsScope, type StatsScope } from "./scope";
import {
  offlineCardStats,
  openStatsTestDatabase,
  STATS_NOW,
  seedStatsTestCollection,
} from "./stats-test-fixtures";

type Connection = Parameters<typeof resolveStatsScope>[0];

function distributions(
  connection: Connection,
  collectionId: string,
  scope: StatsScope,
  { includeSuspended = false, now = STATS_NOW } = {},
) {
  const resolved = resolveStatsScope(connection, collectionId, scope, now);
  if (resolved.status !== "ready")
    throw new Error(`Expected ready Stats scope: ${resolved.status}`);
  const online = queryFsrsDistributions(connection, resolved, includeSuspended);
  if (scope.kind !== "search") {
    // The offline shell must report the same memory distributions from its downloaded snapshot.
    expect(
      offlineCardStats(connection, collectionId, scope, { now, includeSuspended }),
    ).toMatchObject({ status: "ready", fsrsDistributions: closeToNumbers(online) });
  }
  return online;
}

/** Float sums may differ by rounding when Cards are visited in another order. */
function closeToNumbers<T>(value: T): T {
  if (typeof value === "number") return expect.closeTo(value, 12) as T;
  if (Array.isArray(value)) return value.map(closeToNumbers) as T;
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, closeToNumbers(entry)]),
    ) as T;
  }
  return value;
}

function setScheduling(
  connection: Connection,
  id: string,
  changes: Partial<typeof cards.$inferInsert>,
) {
  connection.db.update(cards).set(changes).where(eq(cards.id, id)).run();
}

function withDecay(decay: number) {
  return {
    ...DEFAULT_DECK_PRESET_CONFIG,
    fsrsWeights: [...DEFAULT_DECK_PRESET_CONFIG.fsrsWeights.slice(0, 20), decay],
  };
}

test("live Retrievability follows each Home Deck Preset and changes at Study Day rollover", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const learner = seedStatsTestCollection(connection);
  learner.addDeck("science", "Science");
  learner.addDeck("biology", "Biology", "science");
  learner.command({
    type: "deck_preset.update",
    payload: { id: learner.defaultPresetId, config: withDecay(1) },
  });
  learner.command({
    type: "deck_preset.create",
    payload: { id: "biology-preset", name: "Biology", config: withDecay(0.1) },
  });
  learner.command({
    type: "deck.update",
    payload: { id: "biology", presetId: "biology-preset", overrides: { desiredRetention: 0.95 } },
  });
  for (const [id, deckId] of [
    ["atoms", "science"],
    ["cells", "biology"],
  ] as const) {
    learner.addCard(id, deckId);
    setScheduling(connection, id, {
      state: "review",
      stability: 10,
      difficulty: 2,
      dueDay: "2026-07-30",
      lastReviewStudyDay: "2026-06-20",
    });
  }
  const { collectionId } = learner;
  const scope = { kind: "deck", deckId: "science" } as const;
  const sameDay = distributions(connection, collectionId, scope);
  // At t=20, S=10: decay 1 yields 81.818%; decay 0.1 yields 85.597%.
  expect(sameDay.averageRetrievability).toBeCloseTo(0.8370767, 6);
  expect(sameDay.estimatedTotalKnowledge).toBeCloseTo(1.6741534, 6);
  expect(sameDay.retrievabilityBins.filter(({ count }) => count > 0)).toEqual([
    { lowerBound: 0.8, upperBound: 0.85, count: 1 },
    { lowerBound: 0.85, upperBound: 0.9, count: 1 },
  ]);
  expect(distributions(connection, collectionId, scope, { now: STATS_NOW + 3_600_000 })).toEqual(
    sameDay,
  );
  // 04:00 in New York starts July 11: t=21 for both Cards.
  const nextDay = distributions(connection, collectionId, scope, { now: STATS_NOW + 5_400_000 });
  expect(nextDay.averageRetrievability).toBeCloseTo(0.8317388, 6);
  expect(nextDay.estimatedTotalKnowledge).toBeCloseTo(1.6634775, 6);

  learner.command({
    type: "deck_preset.update",
    payload: { id: "biology-preset", config: withDecay(1) },
  });
  expect(distributions(connection, collectionId, scope).averageRetrievability).toBeCloseTo(
    0.8181818,
    6,
  );
});

test("FSRS distributions exclude New and trashed Cards and separately count uninitialized memory", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const learner = seedStatsTestCollection(connection);
  learner.addDeck("science", "Science");
  const observations = [
    { id: "learning", state: "learning", stability: 0.5, difficulty: 1 },
    { id: "review", state: "review", stability: 7, difficulty: 5.5 },
    {
      id: "buried",
      state: "relearning",
      stability: 30,
      difficulty: 10,
      buriedUntilDay: "2026-07-10",
      buryKind: "sibling",
    },
    { id: "suspended", state: "review", stability: 365, difficulty: 4, suspended: true },
    { id: "hidden-migrated", state: "review", stability: null, difficulty: null, suspended: true },
    { id: "migrated", state: "review", stability: null, difficulty: null },
    { id: "missing-difficulty", state: "review", stability: 7, difficulty: null },
    { id: "zero-stability", state: "review", stability: 0, difficulty: 2 },
    { id: "new", state: "new", stability: 7, difficulty: 3 },
    { id: "trashed", state: "review", stability: 1000, difficulty: 8 },
  ] as const;
  for (const { id, ...scheduling } of observations) {
    learner.addCard(id, "science", id === "review" ? ["selected"] : []);
    setScheduling(connection, id, {
      ...scheduling,
      lastReviewStudyDay: id === "learning" ? "2026-07-11" : "2026-07-10",
    });
  }
  learner.command({ type: "card.trash", payload: { id: "trashed" } });
  const other = seedStatsTestCollection(connection, "bob");
  other.addCard("other-collection");
  setScheduling(connection, "other-collection", { state: "review", stability: 5, difficulty: 5 });

  const { collectionId } = learner;
  const scope = { kind: "collection" } as const;
  const initial = distributions(connection, collectionId, scope);
  expect(initial).toMatchObject({
    initializedCount: 3,
    awaitingInitializationCount: 3,
    medianStability: 7,
    meanStability: 12.5,
    meanDifficulty: 5.5,
    averageRetrievability: 1,
    estimatedTotalKnowledge: 3,
  });
  expect(initial.stabilityBins.filter(({ count }) => count > 0)).toEqual([
    { lowerBound: 0, upperBound: 1, count: 1 },
    { lowerBound: 7, upperBound: 30, count: 1 },
    { lowerBound: 30, upperBound: 90, count: 1 },
  ]);
  expect(initial.difficultyBins.filter(({ count }) => count > 0)).toEqual([
    { lowerBound: 1, upperBound: 2, count: 1 },
    { lowerBound: 5, upperBound: 6, count: 1 },
    { lowerBound: 9, upperBound: 10, count: 1 },
  ]);
  expect(initial.retrievabilityBins.map(({ count }) => count)).toEqual([...Array(19).fill(0), 3]);
  expect(initial.retrievabilityBins.at(-1)).toEqual({ lowerBound: 0.95, upperBound: 1, count: 3 });
  expect(distributions(connection, collectionId, scope, { includeSuspended: true })).toMatchObject({
    initializedCount: 4,
    awaitingInitializationCount: 4,
    medianStability: 18.5,
    meanStability: 100.625,
    meanDifficulty: 5.125,
    averageRetrievability: 1,
    estimatedTotalKnowledge: 4,
  });
  expect(
    distributions(connection, collectionId, { kind: "search", query: "tag:selected" }),
  ).toMatchObject({
    initializedCount: 1,
    awaitingInitializationCount: 0,
    medianStability: 7,
    meanStability: 7,
    meanDifficulty: 5.5,
  });
});

test("a scope with only uninitialized Cards has no FSRS observations or averages", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const learner = seedStatsTestCollection(connection);
  learner.addCard("imported");
  setScheduling(connection, "imported", {
    state: "review",
    scheduledDays: 21,
    dueDay: "2026-07-20",
  });

  const result = distributions(connection, learner.collectionId, { kind: "collection" });
  expect(result).toMatchObject({
    initializedCount: 0,
    awaitingInitializationCount: 1,
    meanStability: null,
    medianStability: null,
    meanDifficulty: null,
    averageRetrievability: null,
    estimatedTotalKnowledge: 0,
  });
  expect(
    [...result.stabilityBins, ...result.difficultyBins, ...result.retrievabilityBins].every(
      ({ count }) => count === 0,
    ),
  ).toBe(true);
});
