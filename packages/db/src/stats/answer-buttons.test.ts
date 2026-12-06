import { expect, test } from "bun:test";
import { readAnkiArchive } from "@openstudy/anki-interop";
import { buildAnkiArchiveFixture } from "@openstudy/anki-interop/test-fixtures";
import type { HistoricalStatsWindow } from "@openstudy/domain";
import { eq } from "drizzle-orm";
import { confirmAnkiImport, stageAnkiImport } from "../anki-import/sessions";
import { cards } from "../schema";
import { queryAnswerButtons } from "./answer-buttons";
import { resolveHistoricalStatsWindow } from "./historical-window";
import { resolveStatsScope, type StatsScope } from "./scope";
import { openStatsTestDatabase, STATS_NOW, seedStatsTestCollection } from "./stats-test-fixtures";

function answerButtons(
  connection: Parameters<typeof queryAnswerButtons>[0],
  collectionId: string,
  preset: HistoricalStatsWindow = "1m",
  scope: StatsScope = { kind: "collection" },
) {
  const resolved = resolveStatsScope(connection, collectionId, scope, STATS_NOW);
  if (resolved.status !== "ready") throw new Error("Expected a resolved Stats scope");
  return queryAnswerButtons(
    connection,
    resolved,
    resolveHistoricalStatsWindow(connection, resolved, preset),
  );
}

test("Answer Buttons groups Learn and Relearn and splits by the interval before each Review, not current maturity", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedStatsTestCollection(connection);
  alice.addCard("now-mature");
  alice.addCard("now-young");
  connection.db
    .update(cards)
    .set({ state: "review", scheduledDays: 40 })
    .where(eq(cards.id, "now-mature"))
    .run();
  connection.db
    .update(cards)
    .set({ state: "review", scheduledDays: 5 })
    .where(eq(cards.id, "now-young"))
    .run();
  alice.addReviews(
    { id: "learn", cardId: "now-mature", kind: "learn", rating: 1 },
    { id: "relearn", cardId: "now-young", kind: "relearn", rating: 4 },
    {
      id: "young",
      cardId: "now-mature",
      kind: "review",
      rating: 2,
      scheduledDaysBefore: 20,
      elapsedDays: 0,
      stateBeforeJson: "not a Review snapshot",
    },
    { id: "mature", cardId: "now-young", kind: "review", rating: 3, scheduledDaysBefore: 21 },
  );

  expect(answerButtons(connection, alice.collectionId)).toEqual({
    learning: { 1: 1, 2: 0, 3: 0, 4: 1 },
    young: { 1: 0, 2: 1, 3: 0, 4: 0 },
    mature: { 1: 0, 2: 0, 3: 1, 4: 0 },
  });
});

const noRatings = { 1: 0, 2: 0, 3: 0, 4: 0 };

test("Answer Buttons excludes unrated or ineligible events and review-kind grades with unknown intervals", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedStatsTestCollection(connection);
  const bob = seedStatsTestCollection(connection, "bob");
  bob.addReviews({ id: "another-collection", kind: "learn", rating: 2 });
  alice.addReviews(
    { id: "cram", kind: "cram", rating: 1 },
    { id: "manual", kind: "manual", rating: 2 },
    { id: "rescheduled", kind: "rescheduled", rating: 4 },
    { id: "undone", kind: "learn", rating: 1, undoneAt: STATS_NOW },
    { id: "unrated", kind: "review", scheduledDaysBefore: 21 },
    { id: "unknown-interval", kind: "review", rating: 3 },
  );

  expect(answerButtons(connection, alice.collectionId, "all")).toEqual({
    learning: noRatings,
    young: noRatings,
    mature: noRatings,
  });
});

test("Answer Buttons counts imported grades without undo snapshots and only includes detached Reviews in Collection", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedStatsTestCollection(connection);
  using archive = readAnkiArchive(
    buildAnkiArchiveFixture({
      version: 1,
      sourceSchedulerVersion: 1,
      media: [],
      configureDatabase(db) {
        // The fixture has a V1 Relearn with ease 2 (Good); add a detached Review with Easy.
        db.run("INSERT INTO revlog VALUES (1700000000456, 99, 0, 4, 28, 21, 2500, 1000, 1)");
      },
    }),
  );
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

  expect(answerButtons(connection, alice.collectionId, "all")).toEqual({
    learning: { 1: 0, 2: 0, 3: 1, 4: 0 },
    young: noRatings,
    mature: { 1: 0, 2: 0, 3: 0, 4: 1 },
  });
  expect(
    answerButtons(connection, alice.collectionId, "all", { kind: "search", query: "tag:one" }),
  ).toEqual({
    learning: { 1: 0, 2: 0, 3: 1, 4: 0 },
    young: noRatings,
    mature: noRatings,
  });
  expect(answerButtons(connection, alice.collectionId)).toEqual({
    learning: noRatings,
    young: noRatings,
    mature: noRatings,
  });
});

test("Answer Buttons returns zero counts for each group in an empty All time scope", () => {
  using database = openStatsTestDatabase();
  const { connection } = database;
  const alice = seedStatsTestCollection(connection);
  expect(answerButtons(connection, alice.collectionId, "all")).toEqual({
    learning: noRatings,
    young: noRatings,
    mature: noRatings,
  });
});
