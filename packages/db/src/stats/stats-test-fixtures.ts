import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DOMAIN_COMMAND_SCHEMA_VERSION, type DomainCommand } from "@openstudy/domain";
import { type CardStatsScope, computeCardStats, getStudyDay } from "@openstudy/scheduler";
import { eq } from "drizzle-orm";
import { type OpenStudyDatabase, openDatabase } from "../client";
import { readCollectionSnapshot } from "../collection-snapshot";
import { executeCollectionCommand } from "../commands";
import { migrateDatabase } from "../migrations";
import { cardTemplates, collections, reviews, user } from "../schema";
import { ensureUserCollectionSeeded } from "../seeding";

// 02:30 in New York with a 04:00 rollover is still the previous Study Day.
export const STATS_NOW = Date.UTC(2026, 6, 11, 6, 30);
export const STATS_TODAY = "2026-07-10";

export function openStatsTestDatabase() {
  const dataDir = mkdtempSync(join(tmpdir(), "openstudy-stats-test-"));
  const connection = openDatabase({ dataDir });
  migrateDatabase(connection);
  return {
    connection,
    [Symbol.dispose]() {
      connection.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/** What the offline shell computes from a downloaded snapshot of the same Collection. */
export function offlineCardStats(
  connection: OpenStudyDatabase,
  collectionId: string,
  scope: CardStatsScope,
  { now = STATS_NOW, includeSuspended = false } = {},
) {
  const owner = connection.db
    .select({ userId: collections.userId })
    .from(collections)
    .where(eq(collections.id, collectionId))
    .get();
  if (!owner) throw new Error("Expected a Collection");
  const snapshot = readCollectionSnapshot(connection, {
    userId: owner.userId,
    collectionId,
    instanceOrigin: "https://openstudy.test",
  });
  if (!snapshot) throw new Error("Expected a Collection snapshot");
  return computeCardStats(snapshot, scope, getStudyDay(now, snapshot.collection), {
    includeSuspended,
  });
}

export function seedStatsTestCollection(connection: OpenStudyDatabase, userId = "alice") {
  connection.db
    .insert(user)
    .values({
      id: userId,
      name: userId,
      email: `${userId}@example.test`,
      createdAt: new Date(STATS_NOW),
      updatedAt: new Date(STATS_NOW),
    })
    .run();
  const seed = ensureUserCollectionSeeded(connection, userId, {
    now: STATS_NOW,
    timezone: "America/New_York",
  });
  const basicNoteTypeId = seed.standardNoteTypeIds.basic;
  const template = connection.db
    .select({ id: cardTemplates.id })
    .from(cardTemplates)
    .where(eq(cardTemplates.noteTypeId, basicNoteTypeId))
    .get();
  if (!template) throw new Error("Expected a Basic Card Template");

  function command(command: DomainCommand) {
    const result = executeCollectionCommand(
      connection,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: crypto.randomUUID(),
        collectionId: seed.collectionId,
        command,
      },
      { now: STATS_NOW, actorUserId: userId },
    );
    if (!result.ok) throw new Error(result.message);
  }

  return {
    ...seed,
    command,
    addDeck(id: string, name: string, parentDeckId: string | null = null) {
      command({
        type: "deck.create",
        payload: { id, name, parentDeckId, presetId: seed.defaultPresetId },
      });
    },
    addCard(id: string, deckId = seed.defaultDeckId, tags: string[] = []) {
      command({
        type: "note.create",
        payload: {
          id: `${id}-note`,
          noteTypeId: basicNoteTypeId,
          fields: { Front: id, Back: `Answer for ${id}` },
          tags,
          cards: [{ id, deckId, generationKey: template.id }],
        },
      });
    },
    addReviews(
      ...rows: (Pick<typeof reviews.$inferInsert, "id" | "kind"> &
        Partial<Omit<typeof reviews.$inferInsert, "collectionId">>)[]
    ) {
      connection.db
        .insert(reviews)
        .values(
          rows.map((row) => ({
            reviewedAt: STATS_NOW,
            studyDay: STATS_TODAY,
            durationMs: 1_000,
            ...row,
            collectionId: seed.collectionId,
          })),
        )
        .run();
    },
  };
}

export function seedTodayStatsFixture(connection: OpenStudyDatabase) {
  const alice = seedStatsTestCollection(connection);
  alice.addDeck("science", "Science");
  alice.addDeck("biology", "Biology", "science");
  alice.addCard("cell", "biology", ["science::biology"]);
  alice.addCard("cram-only", "biology");
  alice.addReviews(
    {
      id: "learn-again",
      cardId: "cell",
      kind: "learn",
      rating: 1,
      cardStateBefore: "new",
      durationMs: 90_000,
      stateBeforeJson: "not a Review snapshot",
    },
    {
      id: "learn-hard",
      cardId: "cell",
      kind: "learn",
      rating: 2,
      cardStateBefore: "new",
      durationMs: 5_000,
    },
    {
      id: "scheduled-good",
      cardId: "cell",
      kind: "review",
      rating: 3,
      cardStateBefore: "review",
      scheduledDaysBefore: 20,
      elapsedDays: 1,
      durationMs: 10_000,
    },
    {
      id: "detached-easy",
      kind: "relearn",
      rating: 4,
      cardStateBefore: "relearning",
      durationMs: 6_000,
    },
    {
      id: "cram-again",
      cardId: "cram-only",
      kind: "cram",
      rating: 1,
      cardStateBefore: "new",
      durationMs: 4_000,
    },
    { id: "undone", cardId: "cell", kind: "review", rating: 1, undoneAt: STATS_NOW },
    { id: "manual", cardId: "cell", kind: "manual", cardStateBefore: "new" },
    { id: "rescheduled", cardId: "cell", kind: "rescheduled" },
    { id: "yesterday", cardId: "cell", kind: "review", rating: 4, studyDay: "2026-07-09" },
  );
  return alice;
}
