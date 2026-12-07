import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { cards } from "../schema";
import { queryFutureDue } from "./future-due";
import { resolveStatsScope, type StatsScope } from "./scope";
import {
  offlineCardStats,
  openStatsTestDatabase,
  STATS_NOW,
  seedStatsTestCollection,
} from "./stats-test-fixtures";

type Connection = ReturnType<typeof openStatsTestDatabase>["connection"];

function schedule(
  connection: Connection,
  cardId: string,
  state: Partial<typeof cards.$inferInsert>,
) {
  connection.db.update(cards).set(state).where(eq(cards.id, cardId)).run();
}

function forecast(connection: Connection, collectionId: string, scope: StatsScope) {
  const resolved = resolveStatsScope(connection, collectionId, scope, STATS_NOW);
  if (resolved.status !== "ready")
    throw new Error(`Expected a resolved Stats scope: ${resolved.status}`);
  const online = queryFutureDue(connection, resolved);
  if (scope.kind !== "search") {
    // The offline shell must forecast the same workload from its downloaded snapshot.
    expect(offlineCardStats(connection, collectionId, scope)).toMatchObject({
      status: "ready",
      futureDue: {
        ...online,
        averageDailyReviewLoad: expect.closeTo(online.averageDailyReviewLoad, 12),
      },
    });
  }
  return online;
}

const collection = { kind: "collection" } as const;

test("Future Due uses canonical due timing and Home Deck membership even for Cram and migrated Cards", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedStatsTestCollection(connection);
  alice.addDeck("science", "Science");
  alice.addDeck("biology", "Biology", "science");
  alice.addCard("learning", "biology", ["biology"]);
  alice.addCard("relearning", "biology", ["biology"]);
  alice.addCard("migrated", "biology", ["biology"]);
  alice.addCard("cram", "biology");
  alice.addCard("outside");
  alice.addCard("new", "biology");
  const bob = seedStatsTestCollection(connection, "bob");
  bob.addCard("foreign");

  schedule(connection, "learning", { state: "learning", dueAt: STATS_NOW + 60_000 });
  schedule(connection, "relearning", { state: "relearning", dueDay: "2026-07-09" });
  schedule(connection, "migrated", { state: "review", dueDay: "2026-07-10", scheduledDays: 20 });
  schedule(connection, "cram", {
    state: "review",
    dueDay: "2026-07-13",
    scheduledDays: 21,
    filteredDeckId: "filtered",
    filteredCramDueAt: STATS_NOW,
  });
  schedule(connection, "outside", { state: "review", dueDay: "2026-07-13", scheduledDays: 5 });
  schedule(connection, "foreign", { state: "review", dueDay: "2026-07-13", scheduledDays: 10 });
  schedule(connection, "new", { dueDay: "2026-07-10" });

  const today = { studyDay: "2026-07-10", overdue: 1, learning: 1, young: 1, mature: 0 };
  expect(forecast(connection, alice.collectionId, collection).buckets).toEqual([
    today,
    { studyDay: "2026-07-13", overdue: 0, learning: 0, young: 1, mature: 1 },
  ]);
  expect(
    forecast(connection, alice.collectionId, { kind: "deck", deckId: "science" }).buckets,
  ).toEqual([today, { studyDay: "2026-07-13", overdue: 0, learning: 0, young: 0, mature: 1 }]);
  expect(
    forecast(connection, alice.collectionId, { kind: "search", query: "tag:biology" }).buckets,
  ).toEqual([today]);
});

test("Future Due delays actively buried Cards and sums only positive Review-state intervals in scope", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedStatsTestCollection(connection);
  const schedules: Record<string, Partial<typeof cards.$inferInsert>> = {
    "buried-overdue": {
      state: "review",
      dueDay: "2026-07-09",
      scheduledDays: 4,
      buriedUntilDay: "2026-07-12",
      buryKind: "manual",
    },
    "buried-today": {
      state: "relearning",
      dueAt: STATS_NOW,
      scheduledDays: 45, // A long previous interval does not move Relearning into Mature.
      buriedUntilDay: "2026-07-10",
      buryKind: "sibling",
    },
    "buried-future": {
      state: "review",
      dueDay: "2026-07-15",
      scheduledDays: 8,
      buriedUntilDay: "2026-07-10",
      buryKind: "manual",
    },
    "expired-burial": {
      state: "review",
      dueDay: "2026-07-09",
      scheduledDays: 2,
      buriedUntilDay: "2026-07-09",
      buryKind: "manual",
    },
    suspended: { state: "review", dueDay: "2026-07-09", scheduledDays: 1, suspended: true },
    trashed: { state: "review", dueDay: "2026-07-10", scheduledDays: 1 },
    "unscheduled-review": { state: "review", scheduledDays: 4 },
    "unscheduled-learning": { state: "learning", scheduledDays: 1 },
    "zero-interval": { state: "review", scheduledDays: 0 },
    "negative-interval": { state: "review", scheduledDays: -1 },
    "null-interval": { state: "review" },
  };
  for (const [id, scheduling] of Object.entries(schedules)) {
    alice.addCard(id);
    schedule(connection, id, scheduling);
  }
  alice.command({ type: "card.trash", payload: { id: "trashed" } });

  expect(forecast(connection, alice.collectionId, collection)).toEqual({
    buckets: [
      { studyDay: "2026-07-10", overdue: 1, learning: 0, young: 0, mature: 0 },
      { studyDay: "2026-07-11", overdue: 0, learning: 1, young: 0, mature: 0 },
      { studyDay: "2026-07-13", overdue: 0, learning: 0, young: 1, mature: 0 },
      { studyDay: "2026-07-15", overdue: 0, learning: 0, young: 1, mature: 0 },
    ],
    averageDailyReviewLoad: 1.125, // 1/4 + 1/8 + 1/2 + 1/4
    examDeadlines: [],
  });
  expect(
    forecast(connection, alice.collectionId, { kind: "search", query: "tag:no-match" }),
  ).toEqual({
    buckets: [],
    averageDailyReviewLoad: 0,
    examDeadlines: [],
  });
});
