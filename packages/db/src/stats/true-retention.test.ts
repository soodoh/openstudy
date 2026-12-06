import { expect, test } from "bun:test";
import { DEFAULT_DECK_PRESET_CONFIG } from "@openstudy/domain";
import type { OpenStudyDatabase } from "../client";
import { resolveStatsScope, type StatsScope } from "./scope";
import { openStatsTestDatabase, STATS_NOW, seedStatsTestCollection } from "./stats-test-fixtures";
import { queryTrueRetention } from "./true-retention";

function retention(connection: OpenStudyDatabase, collectionId: string, scope: StatsScope) {
  const resolved = resolveStatsScope(connection, collectionId, scope, STATS_NOW);
  if (resolved.status !== "ready") {
    throw new Error(`Expected a resolved Stats scope: ${resolved.status}`);
  }
  return queryTrueRetention(connection, resolved);
}

test("True Retention counts exact passes in fixed inclusive Study Day windows", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedStatsTestCollection(connection);
  const bob = seedStatsTestCollection(connection, "bob");
  alice.addDeck("science", "Science");
  alice.addDeck("biology", "Biology", "science");
  alice.addCard("cell", "biology", ["science"]);
  const review = { kind: "review", cardId: "cell", elapsedDays: 1 } as const;
  const young = { ...review, scheduledDaysBefore: 20 };
  const mature = { ...review, scheduledDaysBefore: 21 };
  alice.addReviews(
    { ...young, id: "today-hard", rating: 2, scheduledDaysBefore: 1 },
    { ...young, id: "today-again", rating: 1, stateBeforeJson: "not a Review snapshot" },
    { ...mature, id: "today-good", rating: 3 },
    { ...mature, id: "today-mature-again", rating: 1 },
    { ...mature, id: "detached-easy", rating: 4, cardId: null, elapsedDays: null },
    { ...young, id: "7d-first", rating: 3, studyDay: "2026-07-04" },
    { ...mature, id: "7d-before", rating: 1, studyDay: "2026-07-03" },
    { ...young, id: "30d-first", rating: 1, studyDay: "2026-06-11" },
    { ...mature, id: "30d-before", rating: 2, studyDay: "2026-06-10" },
    { ...young, id: "365d-first", rating: 4, studyDay: "2025-07-11" },
    { ...mature, id: "365d-before", rating: 1, studyDay: "2025-07-10" },
    { ...young, id: "after-today", rating: 1, studyDay: "2026-07-11" },
    { ...young, id: "same-day", rating: 3, elapsedDays: 0 },
    { ...young, id: "negative-elapsed", rating: 3, elapsedDays: -1 },
    { ...young, id: "short-interval", rating: 3, scheduledDaysBefore: 0.9 },
    { ...mature, id: "unknown-interval", rating: 3, scheduledDaysBefore: null },
    { ...young, id: "undone", rating: 1, undoneAt: STATS_NOW },
    { ...young, id: "unrated", rating: null },
    { ...young, id: "cram", kind: "cram", rating: 4 },
    { ...young, id: "learn", kind: "learn", rating: 4 },
    { ...young, id: "relearn", kind: "relearn", rating: 4 },
    { ...young, id: "manual", kind: "manual" },
    { ...young, id: "rescheduled", kind: "rescheduled" },
  );
  bob.addReviews({ ...mature, id: "foreign", cardId: null, rating: 4 });

  const collection = { kind: "collection" } as const;
  const rawRetention = retention(connection, alice.collectionId, collection);
  expect(rawRetention.windows).toEqual({
    today: {
      young: { passed: 1, total: 2 },
      mature: { passed: 2, total: 3 },
      total: { passed: 3, total: 5 },
    },
    "7d": {
      young: { passed: 2, total: 3 },
      mature: { passed: 2, total: 3 },
      total: { passed: 4, total: 6 },
    },
    "30d": {
      young: { passed: 2, total: 4 },
      mature: { passed: 2, total: 4 },
      total: { passed: 4, total: 8 },
    },
    "365d": {
      young: { passed: 3, total: 5 },
      mature: { passed: 3, total: 5 },
      total: { passed: 6, total: 10 },
    },
    all: {
      young: { passed: 3, total: 6 },
      mature: { passed: 3, total: 6 },
      total: { passed: 6, total: 12 },
    },
  });
  const deck = { kind: "deck", deckId: "science" } as const;
  const search = { kind: "search", query: "tag:science" } as const;
  expect(retention(connection, alice.collectionId, deck).windows.today).toEqual({
    young: { passed: 1, total: 2 },
    mature: { passed: 1, total: 2 },
    total: { passed: 2, total: 4 },
  });
  expect(retention(connection, alice.collectionId, search).windows.all.total).toEqual({
    passed: 5,
    total: 11,
  });

  alice.command({ type: "card.trash", payload: { id: "cell" } });
  expect(retention(connection, alice.collectionId, deck).windows.all.total).toEqual({
    passed: 0,
    total: 0,
  });
  expect(retention(connection, alice.collectionId, search).windows.all.total).toEqual({
    passed: 0,
    total: 0,
  });
  expect(retention(connection, alice.collectionId, collection)).toEqual({
    windows: rawRetention.windows,
    desiredRetention: null,
  });
});

test("True Retention shows a target only when active Cards share the same effective desired retention", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedStatsTestCollection(connection);
  const collection = { kind: "collection" } as const;
  alice.addDeck("science", "Science");
  alice.addDeck("biology", "Biology", "science");
  alice.addDeck("chemistry", "Chemistry", "science");
  alice.addCard("unscoped");
  alice.addCard("cell", "biology", ["science"]);
  alice.addCard("atom", "chemistry", ["science"]);
  alice.command({
    type: "deck.update",
    payload: { id: "biology", overrides: { desiredRetention: 0.94 } },
  });
  alice.command({
    type: "deck_preset.create",
    payload: {
      id: "higher-target",
      name: "Higher target",
      config: { ...DEFAULT_DECK_PRESET_CONFIG, desiredRetention: 0.94 },
    },
  });
  alice.command({
    type: "deck.update",
    payload: { id: "chemistry", presetId: "higher-target", overrides: { desiredRetention: null } },
  });
  alice.command({
    type: "deck.update",
    payload: { id: "science", overrides: { desiredRetention: 0.97 } },
  });
  alice.command({
    type: "card.bulk_set_state",
    payload: { cardIds: ["unscoped"], action: "suspend" },
  });

  expect(retention(connection, alice.collectionId, collection).desiredRetention).toBeNull();
  expect(
    retention(connection, alice.collectionId, { kind: "deck", deckId: "science" }).desiredRetention,
  ).toBe(0.94);
  expect(
    retention(connection, alice.collectionId, { kind: "search", query: "tag:science" }),
  ).toMatchObject({ desiredRetention: 0.94, windows: { all: { total: { passed: 0, total: 0 } } } });
  expect(
    retention(connection, alice.collectionId, { kind: "search", query: "tag:no-match" })
      .desiredRetention,
  ).toBeNull();

  alice.command({ type: "card.trash", payload: { id: "unscoped" } });
  expect(retention(connection, alice.collectionId, collection).desiredRetention).toBe(0.94);
});
