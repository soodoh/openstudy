import { afterEach, expect, test } from "bun:test";
import {
  ensureUserCollectionSeeded,
  migrateDatabase,
  openDatabase,
  reviews,
  user,
} from "@openstudy/db";
import { getUserCollectionStats } from "./stats-service";
import { collectionOf, createTempDirTracker } from "./test-helpers";

const tempDirs = createTempDirTracker("openstudy-stats-service-test-");
afterEach(() => tempDirs.cleanup());

test("Stats resolve the active User's Collection and cannot scope to another User's Deck", () => {
  const connection = openDatabase({ dataDir: tempDirs.create() });
  const now = new Date("2026-07-10T12:00:00Z");
  try {
    migrateDatabase(connection);
    for (const id of ["alice", "bob"]) {
      connection.db
        .insert(user)
        .values({
          id,
          name: id,
          email: `${id}@example.test`,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    }
    const bob = ensureUserCollectionSeeded(connection, "bob", { timezone: "UTC" });
    connection.db
      .insert(reviews)
      .values({
        id: "bob-review",
        collectionId: bob.collectionId,
        kind: "review",
        rating: 2,
        durationMs: 3000,
        studyDay: "2026-07-10",
        reviewedAt: now.getTime(),
      })
      .run();

    const request = { scope: { kind: "collection" }, historicalWindow: "all" } as const;
    expect(
      getUserCollectionStats(collectionOf(connection, "alice"), request, now.getTime()),
    ).toMatchObject({
      ok: true,
      data: { status: "ready", today: { totalCount: 0 }, reviewHistory: [] },
    });
    expect(
      getUserCollectionStats(collectionOf(connection, "bob"), request, now.getTime()),
    ).toMatchObject({
      ok: true,
      data: {
        status: "ready",
        today: { totalCount: 1 },
        reviewHistory: [{ counts: { young: 0, unknown: 1 } }],
        answerButtons: { young: { 2: 0 } },
      },
    });
    expect(
      getUserCollectionStats(collectionOf(connection, "alice"), {
        scope: { kind: "deck", deckId: bob.defaultDeckId },
        historicalWindow: "1m",
      }),
    ).toEqual({ ok: true, data: { status: "deck_not_found" } });
  } finally {
    connection.close();
  }
});
