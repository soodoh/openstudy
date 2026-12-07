import { expect, test } from "bun:test";
import type { StudyDay } from "@openstudy/domain";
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
type Seed = ReturnType<typeof seedStatsTestCollection>;

function setDeadline(seed: Seed, id: string, targetDate: StudyDay) {
  seed.command({
    type: "deck.update",
    payload: { id, overrides: { examDeadline: { targetDate, leadTimeDays: 2 } } },
  });
}

function schedule(connection: Connection, id: string, state: Partial<typeof cards.$inferInsert>) {
  connection.db.update(cards).set(state).where(eq(cards.id, id)).run();
}

function deadlines(connection: Connection, collectionId: string, scope: StatsScope) {
  const resolved = resolveStatsScope(connection, collectionId, scope, STATS_NOW);
  if (resolved.status !== "ready") throw new Error(`Expected a ready scope: ${resolved.status}`);
  const online = queryFutureDue(connection, resolved).examDeadlines;
  if (scope.kind !== "search") {
    const offline = offlineCardStats(connection, collectionId, scope);
    expect(offline.status === "ready" ? offline.futureDue.examDeadlines : offline).toEqual(online);
  }
  return online;
}

test("Future Due shows one inherited Exam Deadline with current workload by Home Deck", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedStatsTestCollection(connection);
  alice.addDeck("science", "Science");
  alice.addDeck("biology", "Biology", "science");
  alice.addDeck("botany", "Botany", "biology");
  setDeadline(alice, "science", "2026-07-16");
  alice.addCard("new", "biology");
  alice.addCard("overdue-filtered", "biology");
  alice.addCard("scheduled", "botany");
  alice.addCard("outside");
  schedule(connection, "overdue-filtered", {
    state: "review",
    dueDay: "2026-07-09",
    filteredDeckId: "filtered",
    filteredCramDueAt: STATS_NOW,
  });
  schedule(connection, "scheduled", { state: "learning", dueAt: STATS_NOW + 60_000 });

  const expected = [
    {
      sourceDeckId: "science",
      deckPath: "Science",
      targetDate: "2026-07-16",
      daysUntilTarget: 6,
      newCount: 1,
      overdueCount: 1,
      scheduledCount: 1,
    },
  ];
  expect(deadlines(connection, alice.collectionId, { kind: "collection" })).toEqual(expected);
  expect(deadlines(connection, alice.collectionId, { kind: "deck", deckId: "biology" })).toEqual(
    expected,
  );
});

test("Future Due workload follows descendant overrides and only Search-matched Cards", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedStatsTestCollection(connection);
  alice.addDeck("science", "Science");
  alice.addDeck("biology", "Biology", "science");
  alice.addDeck("chemistry", "Chemistry", "science");
  setDeadline(alice, "science", "2026-07-16");
  setDeadline(alice, "chemistry", "2026-08-15");
  alice.addCard("matched-new", "biology", ["focus"]);
  alice.addCard("other-new", "biology");
  alice.addCard("buried", "biology");
  alice.addCard("suspended", "biology", ["suspended"]);
  alice.addCard("unscheduled", "biology");
  alice.addCard("trashed", "biology", ["trash"]);
  alice.addCard("chemistry-new", "chemistry");
  schedule(connection, "buried", {
    state: "review",
    dueDay: "2026-07-09",
    buriedUntilDay: "2026-07-10",
    buryKind: "manual",
  });
  schedule(connection, "suspended", { state: "review", dueDay: "2026-07-09", suspended: true });
  schedule(connection, "unscheduled", { state: "review" });
  alice.command({ type: "card.trash", payload: { id: "trashed" } });

  const inherited = {
    sourceDeckId: "science",
    deckPath: "Science",
    targetDate: "2026-07-16",
    daysUntilTarget: 6,
    newCount: 2,
    overdueCount: 0,
    scheduledCount: 1,
  };
  const override = {
    sourceDeckId: "chemistry",
    deckPath: "Science::Chemistry",
    targetDate: "2026-08-15",
    daysUntilTarget: 36,
    newCount: 1,
    overdueCount: 0,
    scheduledCount: 0,
  };
  expect(deadlines(connection, alice.collectionId, { kind: "collection" })).toEqual([
    inherited,
    override,
  ]);
  expect(deadlines(connection, alice.collectionId, { kind: "deck", deckId: "chemistry" })).toEqual([
    override,
  ]);
  expect(deadlines(connection, alice.collectionId, { kind: "search", query: "tag:focus" })).toEqual(
    [{ ...inherited, newCount: 1, scheduledCount: 0 }],
  );
  expect(
    deadlines(connection, alice.collectionId, { kind: "search", query: "tag:suspended" }),
  ).toEqual([{ ...inherited, newCount: 0, scheduledCount: 0 }]);
  expect(deadlines(connection, alice.collectionId, { kind: "search", query: "tag:trash" })).toEqual(
    [],
  );
});

test("Future Due omits trashed Decks and non-future deadlines but keeps applicable empty Decks", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedStatsTestCollection(connection);
  alice.addDeck("science", "Science");
  alice.addDeck("expired", "Expired", "science");
  alice.addDeck("today", "Today");
  alice.addDeck("trashed-deck", "Trashed");
  alice.addCard("expired-new", "expired");
  alice.addCard("trashed-new", "trashed-deck");
  setDeadline(alice, "science", "2026-07-11");
  setDeadline(alice, "expired", "2026-07-09");
  setDeadline(alice, "today", "2026-07-10");
  setDeadline(alice, "trashed-deck", "2026-07-12");
  alice.command({ type: "deck.trash", payload: { id: "trashed-deck" } });

  const emptyDeadline = {
    sourceDeckId: "science",
    deckPath: "Science",
    targetDate: "2026-07-11",
    daysUntilTarget: 1,
    newCount: 0,
    overdueCount: 0,
    scheduledCount: 0,
  };
  expect(deadlines(connection, alice.collectionId, { kind: "collection" })).toEqual([
    emptyDeadline,
  ]);
  expect(deadlines(connection, alice.collectionId, { kind: "deck", deckId: "science" })).toEqual([
    emptyDeadline,
  ]);
  expect(deadlines(connection, alice.collectionId, { kind: "deck", deckId: "expired" })).toEqual(
    [],
  );
});
