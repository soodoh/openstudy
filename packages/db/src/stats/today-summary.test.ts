import { expect, test } from "bun:test";
import { readAnkiArchive } from "@openstudy/anki-interop";
import { buildAnkiArchiveFixture } from "@openstudy/anki-interop/test-fixtures";
import { eq } from "drizzle-orm";
import { confirmAnkiImport, stageAnkiImport } from "../anki-import/sessions";
import { attempts, cards } from "../schema";
import { resolveStatsScope, type StatsScope } from "./scope";
import {
  openStatsTestDatabase,
  STATS_NOW,
  STATS_TODAY,
  seedStatsTestCollection,
  seedTodayStatsFixture,
} from "./stats-test-fixtures";
import { queryTodayStatsBaseline } from "./today-stats-baseline";
import { queryTodaySummary } from "./today-summary";

test("Today Summary counts eligible retained Reviews on the current Study Day, not Attempts or another Collection's history", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedTodayStatsFixture(connection);
  const bob = seedStatsTestCollection(connection, "bob");
  bob.addReviews({ id: "bob-review", kind: "review", rating: 1 });
  connection.db
    .insert(attempts)
    .values({
      id: "attempt-without-review",
      collectionId: alice.collectionId,
      cardId: "cell",
      createdAt: STATS_NOW,
      seed: "seed",
      submittedAnswer: "answer",
      gradingResultJson: "{}",
    })
    .run();

  const resolved = resolveStatsScope(
    connection,
    alice.collectionId,
    { kind: "collection" },
    STATS_NOW,
  );
  expect(resolved.status).toBe("ready");
  if (resolved.status !== "ready") throw new Error("Expected a resolved Collection scope");

  expect(resolved.currentStudyDay).toBe(STATS_TODAY);
  // 90 + 5 + 10 + 6 + 4 seconds (the stored 90s exceeds the default cap).
  // Three of four scheduled grades pass; the Cram Again and Cram New Card do not count.
  expect(queryTodaySummary(connection, resolved)).toEqual({
    totalCount: 5,
    countsByKind: { learn: 2, review: 1, relearn: 1, cram: 1 },
    durationMs: 115_000,
    averageDurationMs: 23_000,
    againCount: 1,
    scheduledCount: 4,
    scheduledPassCount: 3,
    newCardsCount: 1,
  });
});

function today(
  connection: Parameters<typeof queryTodaySummary>[0],
  collectionId: string,
  scope: StatsScope,
) {
  const resolved = resolveStatsScope(connection, collectionId, scope, STATS_NOW);
  if (resolved.status !== "ready")
    throw new Error(`Expected a resolved Stats scope: ${resolved.status}`);
  return queryTodaySummary(connection, resolved);
}

test("Today Summary and its sync baseline count distinct detached New Cards without assigning a Home Deck", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedStatsTestCollection(connection);
  const collection = { kind: "collection" } as const;
  const search = { kind: "search", query: "tag:one" } as const;

  function archiveBytes(rows: readonly (readonly [cardId: number, secondsAgo: number])[]) {
    return buildAnkiArchiveFixture({
      version: 2,
      media: [],
      configureDatabase(db) {
        db.run("UPDATE col SET conf = '{\"schedVer\":2}'");
        db.run("DELETE FROM revlog");
        for (const [cardId, secondsAgo] of rows) {
          db.run("INSERT INTO revlog VALUES (?, ?, 0, 3, -60, 0, 2500, 1000, 0)", [
            STATS_NOW - secondsAgo * 1000,
            cardId,
          ]);
        }
      },
    });
  }

  function importCollection(bytes: Uint8Array) {
    using archive = readAnkiArchive(bytes);
    const staged = stageAnkiImport(connection, alice.collectionId, archive, "additive", STATS_NOW, {
      archiveKind: "colpkg",
    });
    if (!staged.ok) throw new Error(staged.error);
    const imported = confirmAnkiImport(
      connection,
      alice.collectionId,
      staged.data.sessionId,
      "alice",
      STATS_NOW,
    );
    if (!imported.ok) throw new Error(imported.error);
  }

  function expectTotals(totalCount: number, newCardsCount: number) {
    const counters = {
      countsByKind: { learn: totalCount, review: 0, relearn: 0, cram: 0 },
      durationMs: totalCount * 1_000,
      againCount: 0,
      scheduledCount: totalCount,
      scheduledPassCount: totalCount,
      newCardsCount,
    };
    expect(today(connection, alice.collectionId, collection)).toEqual({
      ...counters,
      totalCount,
      averageDurationMs: 1_000,
    });
    const baseline = queryTodayStatsBaseline(connection, alice.collectionId, STATS_NOW);
    expect(baseline?.collection).toEqual(counters);
    expect(Object.values(baseline?.byHomeDeck ?? {})).toEqual([
      {
        countsByKind: { learn: 1, review: 0, relearn: 0, cram: 0 },
        durationMs: 1_000,
        againCount: 0,
        scheduledCount: 1,
        scheduledPassCount: 1,
        newCardsCount: 1,
      },
    ]);
    expect(today(connection, alice.collectionId, search)).toMatchObject({
      totalCount: 1,
      newCardsCount: 1,
    });
  }

  // Source Card 20 is live; IDs 100 and 101 are missing. Two qualifying rows for 100 count once.
  const first = archiveBytes([
    [20, 1],
    [100, 2],
    [100, 3],
    [101, 4],
  ]);
  importCollection(first);
  expectTotals(4, 3);
  importCollection(first);
  expectTotals(4, 3);

  // A different collection snapshot reuses a bare source Card ID. Without independent
  // Card identity, it must not be merged with the first snapshot's detached Card.
  const second = archiveBytes([[100, 5]]);
  importCollection(second);
  expectTotals(5, 4);
  importCollection(second);
  expectTotals(5, 4);
});

test("Deck and Search history follow the current active Home Deck through a move, Trash, and purge", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedTodayStatsFixture(connection);
  const bob = seedStatsTestCollection(connection, "bob");
  bob.addDeck("foreign", "Foreign Deck");
  const collection = { kind: "collection" } as const;
  const science = { kind: "deck", deckId: "science" } as const;
  const destination = { kind: "deck", deckId: alice.defaultDeckId } as const;
  const tagSearch = { kind: "search", query: "tag:science rated:1:3" } as const;
  const deckSearch = { kind: "search", query: "deck:Science tag:science" } as const;
  expect(today(connection, alice.collectionId, science).totalCount).toBe(4);
  expect(today(connection, alice.collectionId, tagSearch).totalCount).toBe(3);
  expect(today(connection, alice.collectionId, deckSearch).totalCount).toBe(3);
  expect(
    resolveStatsScope(
      connection,
      alice.collectionId,
      { kind: "deck", deckId: "foreign" },
      STATS_NOW,
    ),
  ).toEqual({ status: "deck_not_found" });

  connection.db
    .update(cards)
    .set({ deckId: alice.defaultDeckId })
    .where(eq(cards.id, "cell"))
    .run();
  expect(today(connection, alice.collectionId, science).totalCount).toBe(1);
  expect(today(connection, alice.collectionId, destination).totalCount).toBe(3);
  expect(today(connection, alice.collectionId, deckSearch).totalCount).toBe(0);
  expect(today(connection, alice.collectionId, tagSearch).totalCount).toBe(3);
  const retained = today(connection, alice.collectionId, collection);
  expect(retained.totalCount).toBe(5);

  alice.command({ type: "card.trash", payload: { id: "cell" } });
  expect(today(connection, alice.collectionId, destination).totalCount).toBe(0);
  expect(today(connection, alice.collectionId, tagSearch).totalCount).toBe(0);
  expect(today(connection, alice.collectionId, collection)).toEqual(retained);

  alice.command({ type: "trash.purge_items", payload: { cardIds: ["cell"] } });
  expect(today(connection, alice.collectionId, destination).totalCount).toBe(0);
  expect(today(connection, alice.collectionId, tagSearch).totalCount).toBe(0);
  expect(today(connection, alice.collectionId, collection)).toEqual(retained);
});

test("distinguishes an invalid Search, an empty match, and a Cram-only scope with no scheduled grades", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedTodayStatsFixture(connection);
  const invalid = resolveStatsScope(
    connection,
    alice.collectionId,
    { kind: "search", query: "is:typo" },
    STATS_NOW,
  );
  expect(invalid).toMatchObject({
    status: "invalid_search",
    diagnostics: [expect.objectContaining({ message: expect.any(String) })],
  });
  expect(today(connection, alice.collectionId, { kind: "search", query: "tag:no-match" })).toEqual({
    totalCount: 0,
    countsByKind: { learn: 0, review: 0, relearn: 0, cram: 0 },
    durationMs: 0,
    averageDurationMs: null,
    againCount: 0,
    scheduledCount: 0,
    scheduledPassCount: 0,
    newCardsCount: 0,
  });
  expect(
    today(connection, alice.collectionId, { kind: "search", query: "cram-only" }),
  ).toMatchObject({
    totalCount: 1,
    averageDurationMs: 4_000,
    againCount: 0,
    scheduledCount: 0,
    scheduledPassCount: 0,
    newCardsCount: 0,
  });
});
