import { expect, test } from "bun:test";
import { readAnkiArchive } from "@openstudy/anki-interop";
import { buildAnkiArchiveFixture } from "@openstudy/anki-interop/test-fixtures";
import { asc, eq, isNotNull } from "drizzle-orm";
import { confirmAnkiImport, stageAnkiImport } from "../anki-import/sessions";
import type { OpenStudyDatabase } from "../client";
import { attempts, cards, reviews } from "../schema";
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

function archiveBytes(
  rows: readonly (readonly [
    cardId: number,
    secondsAgo: number,
    durationMs?: number,
    reviewKind?: number,
  ])[],
) {
  return buildAnkiArchiveFixture({
    version: 2,
    media: [],
    configureDatabase(db) {
      db.run("UPDATE col SET conf = '{\"schedVer\":2}'");
      db.run("DELETE FROM revlog");
      for (const [cardId, secondsAgo, durationMs = 1_000, reviewKind = 0] of rows) {
        db.run("INSERT INTO revlog VALUES (?, ?, 0, 3, -60, 0, 2500, ?, ?)", [
          STATS_NOW - secondsAgo * 1000,
          cardId,
          durationMs,
          reviewKind,
        ]);
      }
    },
  });
}

function stageCollectionArchive(
  connection: OpenStudyDatabase,
  collectionId: string,
  bytes: Uint8Array,
  now = STATS_NOW,
) {
  using archive = readAnkiArchive(bytes);
  const staged = stageAnkiImport(connection, collectionId, archive, "additive", now, {
    archiveKind: "colpkg",
  });
  if (!staged.ok) throw new Error(staged.error);
  return staged.data.sessionId;
}

function confirmCollectionArchive(
  connection: OpenStudyDatabase,
  collectionId: string,
  sessionId: string,
  user = "alice",
  now = STATS_NOW,
) {
  const imported = confirmAnkiImport(connection, collectionId, sessionId, user, now);
  if (!imported.ok) throw new Error(imported.error);
  return imported.data;
}

function loadReviewHistory(connection: OpenStudyDatabase, collectionId: string) {
  return connection.db
    .select()
    .from(reviews)
    .where(eq(reviews.collectionId, collectionId))
    .orderBy(asc(reviews.reviewedAt))
    .all();
}

test("Today Summary and its sync baseline count distinct detached New Cards without assigning a Home Deck", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedStatsTestCollection(connection);
  const collection = { kind: "collection" } as const;
  const search = { kind: "search", query: "tag:one" } as const;

  function importCollection(bytes: Uint8Array) {
    const session = stageCollectionArchive(connection, alice.collectionId, bytes);
    confirmCollectionArchive(connection, alice.collectionId, session);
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

test("only an exact missing Card history reimport recovers legacy detached New Card identity", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedStatsTestCollection(connection);
  const bob = seedStatsTestCollection(connection, "bob");
  const stage = (bytes: Uint8Array) =>
    stageCollectionArchive(connection, alice.collectionId, bytes);
  const confirm = (session: string) =>
    confirmCollectionArchive(connection, alice.collectionId, session);
  const first = archiveBytes([
    [20, 1],
    [100, 2],
    [100, 3],
  ]);
  confirm(stage(first));
  confirmCollectionArchive(
    connection,
    bob.collectionId,
    stageCollectionArchive(connection, bob.collectionId, first),
    "bob",
  );

  const loadHistory = (collectionId: string) => loadReviewHistory(connection, collectionId);
  const aliceHistory = loadHistory(alice.collectionId);
  const originalKey = aliceHistory[0]?.detachedImportCardKey;
  expect(originalKey).toBeString();
  // Simulate anonymous Reviews retained when the nullable key column was added.
  connection.db
    .update(reviews)
    .set({ detachedImportCardKey: null })
    .where(isNotNull(reviews.detachedImportCardKey))
    .run();
  const bobLegacy = loadHistory(bob.collectionId);
  const expectCounters = (totalCount: number, newCardsCount: number) => {
    expect(today(connection, alice.collectionId, { kind: "collection" })).toMatchObject({
      totalCount,
      newCardsCount,
    });
    expect(
      queryTodayStatsBaseline(connection, alice.collectionId, STATS_NOW)?.collection,
    ).toMatchObject({
      countsByKind: { learn: totalCount },
      newCardsCount,
    });
    expect(
      today(connection, alice.collectionId, { kind: "search", query: "tag:one" }),
    ).toMatchObject({
      totalCount: 1,
      newCardsCount: 1,
    });
  };
  expectCounters(3, 1);

  // The decoder drops this invalid kind and does not report its source Card ID.
  const malformed = archiveBytes([
    [20, 1],
    [100, 2],
    [100, 3],
    [20, 4, 1_000, 6],
  ]);
  confirm(stage(malformed));
  const legacy = aliceHistory.map((row) => ({ ...row, detachedImportCardKey: null }));
  expect(loadHistory(alice.collectionId)).toEqual(legacy);
  expectCounters(3, 1);

  // Same Card ID and timestamps, but the second Review has different source evidence.
  const near = archiveBytes([
    [20, 1],
    [100, 2],
    [100, 3, 2_000],
  ]);
  confirm(stage(near));
  const afterNear = loadHistory(alice.collectionId);
  const nearReview = afterNear.find((row) => row.durationMs === 2_000);
  expect(nearReview?.detachedImportCardKey).toBeString();
  expect(nearReview?.detachedImportCardKey).not.toBe(originalKey);
  expect(afterNear.filter((row) => row.id !== nearReview?.id)).toEqual(legacy);
  expectCounters(4, 2);
  confirm(stage(near));
  expect(loadHistory(alice.collectionId)).toEqual(afterNear);
  expectCounters(4, 2);

  const exact = stage(first);
  expect(loadHistory(alice.collectionId)).toEqual(afterNear);
  const report = confirm(exact);
  expect(
    report.entries.filter(({ entity, category }) => entity === "Review" && category === "create"),
  ).toEqual([]);
  const repaired = loadHistory(alice.collectionId);
  expect(repaired.filter((row) => row.id !== nearReview?.id)).toEqual(aliceHistory);
  expect(repaired.find((row) => row.id === nearReview?.id)).toEqual(nearReview);
  expect(loadHistory(bob.collectionId)).toEqual(bobLegacy);
  expectCounters(4, 3);

  confirm(stage(first));
  expect(loadHistory(alice.collectionId)).toEqual(repaired);
  expectCounters(4, 3);
});

test("a future-dated Review blocks legacy identity repair only for its source Card's history", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const { collectionId } = seedStatsTestCollection(connection);
  function importCollection(bytes: Uint8Array, now = STATS_NOW) {
    const session = stageCollectionArchive(connection, collectionId, bytes, now);
    return confirmCollectionArchive(connection, collectionId, session, "alice", now);
  }

  importCollection(
    archiveBytes([
      [20, 1],
      [100, 2],
      [100, 3],
      [101, 4],
    ]),
  );
  const [otherCard, ...original] = loadReviewHistory(connection, collectionId);
  expect(otherCard?.detachedImportCardKey).toBeString();
  connection.db
    .update(reviews)
    .set({ detachedImportCardKey: null })
    .where(eq(reviews.collectionId, collectionId))
    .run();
  const legacy = original.map((row) => ({ ...row, detachedImportCardKey: null }));
  const futureAt = STATS_NOW + 1_000;
  const archive = archiveBytes([
    [20, 1],
    [100, 2],
    [100, 3],
    [101, 4],
    [100, -1],
  ]);
  const report = importCollection(archive);
  expect(report.entries).toContainEqual({
    category: "omission",
    entity: "Review",
    reason: "Invalid source Review fields",
    count: 1,
    items: [{ id: String(futureAt), label: String(futureAt) }],
  });
  const [repaired, ...afterRejected] = loadReviewHistory(connection, collectionId);
  if (!repaired) throw new Error("Expected the unaffected detached Review");
  expect(repaired.detachedImportCardKey).toBeString();
  expect(
    afterRejected.filter((row) => row.cardId === null).map((row) => row.detachedImportCardKey),
  ).toEqual([null, null]);
  expect(afterRejected).toEqual(legacy);

  importCollection(archive, STATS_NOW + 2_000);
  const afterAccepted = loadReviewHistory(connection, collectionId);
  expect(afterAccepted.slice(0, -1)).toEqual([repaired, ...legacy]);
  expect(afterAccepted.at(-1)).toMatchObject({ reviewedAt: futureAt, cardId: null });
  expect(afterAccepted.at(-1)?.detachedImportCardKey).toBeString();
  expect(afterAccepted.at(-1)?.detachedImportCardKey).not.toBe(repaired.detachedImportCardKey);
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
