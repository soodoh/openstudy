import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { listFilteredDeckSummaries } from "../filtered-deck-queries";
import { cards, cardTemplates } from "../schema";
import { queryCardCounts } from "./card-counts";
import { resolveStatsScope, type StatsScope } from "./scope";
import {
  offlineCardStats,
  openStatsTestDatabase,
  STATS_NOW,
  STATS_TODAY,
  seedStatsTestCollection,
} from "./stats-test-fixtures";

function cardCounts(
  connection: Parameters<typeof queryCardCounts>[0],
  collectionId: string,
  scope: StatsScope = { kind: "collection" },
  now = STATS_NOW,
) {
  const resolved = resolveStatsScope(connection, collectionId, scope, now);
  if (resolved.status !== "ready")
    throw new Error(`Expected a resolved Stats scope: ${resolved.status}`);
  const online = queryCardCounts(connection, resolved);
  if (scope.kind !== "search") {
    // The offline shell must report the same Card Counts from its downloaded snapshot.
    expect(offlineCardStats(connection, collectionId, scope, { now })).toMatchObject({
      status: "ready",
      cardCounts: online,
    });
  }
  return online;
}

test("Card Counts partition active Cards by suspension, burial, state, and the 21-day interval boundary", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedStatsTestCollection(connection);
  const bob = seedStatsTestCollection(connection, "bob");
  bob.addCard("other-user");
  alice.addCard("new");
  for (const [id, scheduling] of [
    [
      "suspended-and-buried",
      { state: "relearning", suspended: true, buriedUntilDay: STATS_TODAY, buryKind: "manual" },
    ],
    [
      "buried-today",
      { state: "review", scheduledDays: 21, buriedUntilDay: STATS_TODAY, buryKind: "sibling" },
    ],
    ["buried-through-tomorrow", { buriedUntilDay: "2026-07-11", buryKind: "manual" }],
    ["expired-burial", { state: "relearning", buriedUntilDay: "2026-07-09", buryKind: "manual" }],
    ["learning", { state: "learning", scheduledDays: 30 }],
    ["below-threshold", { state: "review", scheduledDays: 20.99, stability: 50, difficulty: 5 }],
    ["at-threshold", { state: "review", scheduledDays: 21, stability: null, difficulty: null }],
    ["above-threshold", { state: "review", scheduledDays: 22, stability: 5, difficulty: 5 }],
  ] as const) {
    alice.addCard(id);
    connection.db.update(cards).set(scheduling).where(eq(cards.id, id)).run();
  }

  expect(cardCounts(connection, alice.collectionId)).toEqual({
    totalCards: 9,
    totalNotes: 9,
    countsByBucket: { suspended: 1, buried: 2, new: 1, learning: 2, young: 1, mature: 2 },
    relearningCount: 1,
  });
  // The exact rollover ends today's burial without any write to Card state.
  expect(
    cardCounts(connection, alice.collectionId, { kind: "collection" }, Date.UTC(2026, 6, 11, 8)),
  ).toMatchObject({
    countsByBucket: { suspended: 1, buried: 1, new: 1, learning: 2, young: 1, mature: 3 },
    relearningCount: 1,
  });
});

test("Card Counts deduplicate active Notes and follow Home Deck and Search scope during Filtered Deck study", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedStatsTestCollection(connection);
  alice.addDeck("science", "Science");
  alice.addDeck("biology", "Biology", "science");
  const noteTypeId = alice.standardNoteTypeIds.basic_reversed;
  const [front, back] = connection.db
    .select({ id: cardTemplates.id })
    .from(cardTemplates)
    .where(eq(cardTemplates.noteTypeId, noteTypeId))
    .all();
  if (!front || !back) throw new Error("Expected two reversed Note Type templates");
  alice.command({
    type: "note.create",
    payload: {
      id: "shared-note",
      noteTypeId,
      fields: { Front: "Cell", Back: "Basic unit of life" },
      tags: ["shared"],
      cards: [
        { id: "front", deckId: "biology", generationKey: front.id },
        { id: "back", deckId: alice.defaultDeckId, generationKey: back.id },
      ],
    },
  });
  alice.addCard("trashed", "biology", ["shared"]);
  alice.command({ type: "card.trash", payload: { id: "trashed" } });
  alice.command({
    type: "filtered_deck.create",
    payload: {
      id: "filtered",
      name: "Filtered study",
      filters: [{ search: "tag:shared", limit: 10, order: "order_added" }],
      reschedule: false,
      buildNow: true,
    },
  });
  expect(listFilteredDeckSummaries(connection, alice.collectionId, STATS_NOW)).toMatchObject([
    { id: "filtered", totalCards: 2 },
  ]);
  const deck = { kind: "deck", deckId: "science" } as const;
  expect(cardCounts(connection, alice.collectionId)).toMatchObject({
    totalCards: 2,
    totalNotes: 1,
  });
  expect(
    cardCounts(connection, alice.collectionId, { kind: "search", query: "tag:shared" }),
  ).toMatchObject({ totalCards: 2, totalNotes: 1 });
  expect(cardCounts(connection, alice.collectionId, deck)).toMatchObject({
    totalCards: 1,
    totalNotes: 1,
  });
  expect(
    cardCounts(connection, alice.collectionId, {
      kind: "search",
      query: "deck:Science tag:shared",
    }),
  ).toMatchObject({ totalCards: 1, totalNotes: 1 });

  connection.db
    .update(cards)
    .set({ deckId: alice.defaultDeckId })
    .where(eq(cards.id, "front"))
    .run();
  expect(cardCounts(connection, alice.collectionId, deck)).toEqual({
    totalCards: 0,
    totalNotes: 0,
    countsByBucket: { suspended: 0, buried: 0, new: 0, learning: 0, young: 0, mature: 0 },
    relearningCount: 0,
  });
  expect(cardCounts(connection, alice.collectionId)).toMatchObject({
    totalCards: 2,
    totalNotes: 1,
  });
});

test("offline Card Counts follow only the active Deck subtree and reject a trashed Deck scope", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedStatsTestCollection(connection);
  alice.addDeck("science", "Science");
  alice.addDeck("biology", "Biology", "science");
  alice.addDeck("botany", "Botany", "biology");
  alice.addCard("science-card", "science");
  alice.addCard("biology-card", "biology");
  alice.addCard("botany-card", "botany");
  alice.command({ type: "deck.trash", payload: { id: "biology" } });

  const science = { kind: "deck", deckId: "science" } as const;
  expect(cardCounts(connection, alice.collectionId, science)).toMatchObject({ totalCards: 1 });
  for (const deckId of ["biology", "botany", "missing"]) {
    const scope = { kind: "deck", deckId } as const;
    expect(resolveStatsScope(connection, alice.collectionId, scope, STATS_NOW)).toEqual({
      status: "deck_not_found",
    });
    expect(offlineCardStats(connection, alice.collectionId, scope)).toEqual({
      status: "deck_not_found",
    });
  }
});
