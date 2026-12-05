import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInitialSchedulingState, DOMAIN_COMMAND_SCHEMA_VERSION } from "@openstudy/domain";
import { eq } from "drizzle-orm";
import {
  cardTemplates,
  ensureUserCollectionSeeded,
  evaluateCollectionSearchCardIds,
  executeCollectionCommand,
  mediaAssets,
  migrateDatabase,
  type OpenStudyDatabase,
  openDatabase,
  queryCollectionBrowser,
  user,
} from "./index";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-db-browser-test-"));
  tempDirs.push(dir);
  return dir;
}

function setupUser(conn: OpenStudyDatabase, userId: string, email: string, now: number) {
  conn.db
    .insert(user)
    .values({
      id: userId,
      name: email,
      email,
      emailVerified: true,
      role: "user",
      createdAt: new Date(now),
      updatedAt: new Date(now),
    })
    .run();
  return ensureUserCollectionSeeded(conn, userId, { timezone: "UTC", now });
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("@openstudy/db browser-queries & shared Collection search", () => {
  test("evaluates structured search queries, excludes trashed entities, respects Collection isolation, computes sidebar facets, and sorts Cards & Notes", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    const now = Date.UTC(2026, 6, 10, 12, 0, 0); // Study Day 2026-07-10 in UTC
    const fiveDaysAgo = now - 5 * 86_400_000;
    const tenDaysAgo = now - 10 * 86_400_000;

    try {
      migrateDatabase(conn);
      const alice = setupUser(conn, "usr-alice", "alice@openstudy.test", tenDaysAgo);
      const bob = setupUser(conn, "usr-bob", "bob@openstudy.test", tenDaysAgo);

      // Create hierarchical Decks for Alice: Science -> Biology
      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-deck-sci",
          collectionId: alice.collectionId,
          command: {
            type: "deck.create",
            payload: {
              id: "deck-science",
              parentDeckId: null,
              name: "Science",
              presetId: alice.defaultPresetId,
            },
          },
        }).ok,
      ).toBe(true);

      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-deck-bio",
          collectionId: alice.collectionId,
          command: {
            type: "deck.create",
            payload: {
              id: "deck-biology",
              parentDeckId: "deck-science",
              name: "Biology",
              presetId: alice.defaultPresetId,
            },
          },
        }).ok,
      ).toBe(true);

      const basicTpl = conn.db
        .select()
        .from(cardTemplates)
        .where(eq(cardTemplates.noteTypeId, alice.standardNoteTypeIds.basic))
        .all()[0];
      if (!basicTpl) {
        throw new Error("Expected Basic card template");
      }
      const revTpls = conn.db
        .select()
        .from(cardTemplates)
        .where(eq(cardTemplates.noteTypeId, alice.standardNoteTypeIds.basic_reversed))
        .all();
      const [revTpl1, revTpl2] = revTpls;
      if (!revTpl1 || !revTpl2) {
        throw new Error("Expected 2 Basic (and reversed card) templates");
      }

      // Insert Media Asset metadata rows for audio & image checks
      conn.db
        .insert(mediaAssets)
        .values([
          {
            id: "asset-audio-1",
            collectionId: alice.collectionId,
            originalFilename: "pronunciation.mp3",
            mimeType: "audio/mpeg",
            byteSize: 1024,
            sha256: "a".repeat(64),
            isStaticTemplateAsset: false,
            createdAt: fiveDaysAgo,
          },
          {
            id: "asset-image-1",
            collectionId: alice.collectionId,
            originalFilename: "cell.png",
            mimeType: "image/png",
            byteSize: 2048,
            sha256: "b".repeat(64),
            isStaticTemplateAsset: false,
            createdAt: fiveDaysAgo,
          },
        ])
        .run();

      // Note 1 (Science::Biology, Basic, audio, review due, leech, lapses=3, rated today)
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-note-1",
            collectionId: alice.collectionId,
            command: {
              type: "note.create",
              payload: {
                id: "note-bio-1",
                noteTypeId: alice.standardNoteTypeIds.basic,
                fields: {
                  Front: "<b>Mitochondria</b> [sound:openstudy-media://asset-audio-1]",
                  Back: "Generates ATP in eukaryotes",
                },
                tags: ["science::biology", "leech"],
                cards: [
                  {
                    id: "card-bio-1",
                    generationKey: basicTpl.id,
                    deckId: "deck-biology",
                    scheduling: {
                      ...createInitialSchedulingState(1),
                      state: "review",
                      dueDay: "2026-07-10",
                      scheduledDays: 24,
                      stability: 30,
                      difficulty: 6.4,
                      reps: 10,
                      lapses: 3,
                      lastReviewAt: now - 86_400_000,
                      lastReviewStudyDay: "2026-07-09",
                    },
                  },
                ],
              },
            },
          },
          { now: fiveDaysAgo },
        ).ok,
      ).toBe(true);

      // Record a non-undone Review on card-bio-1 today so rated:1 matches it
      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-rev-1",
          collectionId: alice.collectionId,
          command: {
            type: "review.record",
            payload: {
              id: "rev-bio-1",
              cardId: "card-bio-1",
              attemptId: null,
              reviewedAt: now - 10_000,
              studyDay: "2026-07-10",
              kind: "review",
              rating: 3,
              durationMs: 3200,
              cardStateBefore: "review",
              scheduledDaysBefore: 24,
              elapsedDays: 24,
              stateBefore: {
                scheduling: createInitialSchedulingState(1),
                buriedSiblingIds: [],
                addedLeechTag: false,
              },
              nextScheduling: {
                ...createInitialSchedulingState(1),
                state: "review",
                dueDay: "2026-07-10",
                scheduledDays: 24,
                stability: 30,
                difficulty: 6.4,
                reps: 10,
                lapses: 3,
                lastReviewAt: now - 10_000,
                lastReviewStudyDay: "2026-07-10",
              },
            },
          },
        }).ok,
      ).toBe(true);

      // Note 2 (Science, Basic Reversed -> 2 cards, image, untagged, added today, card-2 suspended)
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-note-2",
            collectionId: alice.collectionId,
            command: {
              type: "note.create",
              payload: {
                id: "note-sci-2",
                noteTypeId: alice.standardNoteTypeIds.basic_reversed,
                fields: {
                  Front: 'Chloroplast <img src="openstudy-media://asset-image-1" alt="cell" />',
                  Back: "Photosynthesis site",
                },
                tags: [],
                cards: [
                  {
                    id: "card-sci-2a",
                    generationKey: revTpl1.id,
                    deckId: "deck-science",
                    scheduling: {
                      ...createInitialSchedulingState(2),
                      state: "new",
                    },
                  },
                  {
                    id: "card-sci-2b",
                    generationKey: revTpl2.id,
                    deckId: "deck-science",
                    scheduling: {
                      ...createInitialSchedulingState(3),
                      state: "learning",
                      dueAt: now - 5_000,
                      suspended: true,
                    },
                  },
                ],
              },
            },
          },
          { now },
        ).ok,
      ).toBe(true);

      // Note 3 (Trashed Note in Science -> must NEVER appear in active search results)
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-note-3",
            collectionId: alice.collectionId,
            command: {
              type: "note.create",
              payload: {
                id: "note-trashed",
                noteTypeId: alice.standardNoteTypeIds.basic,
                fields: { Front: "Mitochondria trashed copy", Back: "Should not match" },
                tags: ["science"],
                cards: [
                  {
                    id: "card-trashed",
                    generationKey: basicTpl.id,
                    deckId: "deck-science",
                  },
                ],
              },
            },
          },
          { now },
        ).ok,
      ).toBe(true);
      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-trash-note-3",
          collectionId: alice.collectionId,
          command: { type: "note.trash", payload: { id: "note-trashed" } },
        }).ok,
      ).toBe(true);

      // Bob's Note in another Collection -> must NEVER leak into Alice's search
      const bobBasicTpl = conn.db
        .select()
        .from(cardTemplates)
        .where(eq(cardTemplates.noteTypeId, bob.standardNoteTypeIds.basic))
        .all()[0];
      if (!bobBasicTpl) {
        throw new Error("Expected Bob Basic card template");
      }
      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-bob-note",
          collectionId: bob.collectionId,
          command: {
            type: "note.create",
            payload: {
              id: "note-bob-1",
              noteTypeId: bob.standardNoteTypeIds.basic,
              fields: { Front: "Mitochondria Bob", Back: "Isolated" },
              tags: ["science"],
              cards: [
                { id: "card-bob-1", generationKey: bobBasicTpl.id, deckId: bob.defaultDeckId },
              ],
            },
          },
        }).ok,
      ).toBe(true);

      // 1. Empty query returns all 3 active Alice cards (excludes trashed + Bob)
      const allCards = queryCollectionBrowser(conn, alice.collectionId, {
        mode: "cards",
        query: "",
        now,
      });
      expect(allCards?.valid).toBe(true);
      expect(allCards?.cards.map((c) => c.cardId).sort()).toEqual([
        "card-bio-1",
        "card-sci-2a",
        "card-sci-2b",
      ]);

      // 2. Plain text HTML-stripped substring search ("mito" matches Mitochondria, ignores trashed/Bob)
      const mitoRes = queryCollectionBrowser(conn, alice.collectionId, {
        mode: "cards",
        query: "mito",
        now,
      });
      expect(mitoRes?.cards.map((c) => c.cardId)).toEqual(["card-bio-1"]);

      // 3. deck: subtree vs deck:exact:
      expect(
        [
          ...evaluateCollectionSearchCardIds(conn, alice.collectionId, "deck:Science", now).cardIds,
        ].sort(),
      ).toEqual(["card-bio-1", "card-sci-2a", "card-sci-2b"]);
      expect(
        [
          ...evaluateCollectionSearchCardIds(conn, alice.collectionId, "deck:exact:Science", now)
            .cardIds,
        ].sort(),
      ).toEqual(["card-sci-2a", "card-sci-2b"]);

      // 4. tag: subtree, tag:none, has:audio, has:image, is:due, is:suspended, prop:, added:, rated:
      expect(
        evaluateCollectionSearchCardIds(
          conn,
          alice.collectionId,
          "tag:science has:audio rated:1",
          now,
        ).cardIds,
      ).toEqual(["card-bio-1"]);
      expect(
        evaluateCollectionSearchCardIds(
          conn,
          alice.collectionId,
          "tag:none has:image added:1 -is:suspended",
          now,
        ).cardIds,
      ).toEqual(["card-sci-2a"]);
      expect(
        evaluateCollectionSearchCardIds(conn, alice.collectionId, "is:suspended", now).cardIds,
      ).toEqual(["card-sci-2b"]);
      expect(
        evaluateCollectionSearchCardIds(
          conn,
          alice.collectionId,
          "prop:lapses>=3 prop:ivl>=21 prop:s>=25",
          now,
        ).cardIds,
      ).toEqual(["card-bio-1"]);

      // 5. Notes mode deduplicates matching cards by Note ID and populates homeDecks + cardCount
      const notesRes = queryCollectionBrowser(conn, alice.collectionId, {
        mode: "notes",
        query: "deck:Science",
        sortBy: "cardCount",
        sortDirection: "desc",
        now,
      });
      expect(notesRes?.valid).toBe(true);
      expect(notesRes?.notes.map((n) => ({ id: n.noteId, count: n.cardCount }))).toEqual([
        { id: "note-sci-2", count: 2 },
        { id: "note-bio-1", count: 1 },
      ]);

      // 6. Rejects flag: with inline diagnostic and does not silently drop invalid token
      const flagRes = queryCollectionBrowser(conn, alice.collectionId, {
        mode: "cards",
        query: "deck:Science flag:2",
        now,
      });
      expect(flagRes?.valid).toBe(false);
      expect(flagRes?.diagnostics).toHaveLength(1);
      expect(flagRes?.diagnostics[0]?.code).toBe("UNSUPPORTED_FLAG_TOKEN");
      expect(flagRes?.cards).toEqual([]);

      // 7. Sidebar facets reflect active Decks tree, hierarchical Tags tree, Note Types, and Quick States
      expect(allCards?.facets.decks.find((d) => d.id === "deck-science")?.cardCount).toBe(3);
      expect(allCards?.facets.decks.find((d) => d.id === "deck-biology")?.cardCount).toBe(1);
      expect(allCards?.facets.states.new).toBe(1);
      expect(allCards?.facets.states.due).toBe(1);
      expect(allCards?.facets.states.suspended).toBe(1);
      expect(allCards?.facets.states.leech).toBe(1);
      expect(allCards?.facets.tags.map((t) => t.fullTag)).toContain("science");
      expect(
        allCards?.facets.tags.find((t) => t.fullTag === "science")?.children.map((c) => c.fullTag),
      ).toEqual(["science::biology"]);
    } finally {
      conn.close();
    }
  });

  test("rated:<N> excludes unrated manual and rescheduled Reviews (card.set_due_date, card.reset, deck_preset.reschedule_cards)", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    const now = Date.UTC(2026, 6, 10, 12, 0, 0); // Study Day 2026-07-10 in UTC

    try {
      migrateDatabase(conn);
      const alice = setupUser(conn, "usr-rated", "rated@openstudy.test", now - 86_400_000);
      const basicTpl = conn.db
        .select()
        .from(cardTemplates)
        .where(eq(cardTemplates.noteTypeId, alice.standardNoteTypeIds.basic))
        .all()[0];
      if (!basicTpl) {
        throw new Error("Expected Basic card template");
      }

      // Create 3 cards: one rated, one manually set due date, one reset
      const createCard = (noteId: string, cardId: string, front: string, opId: string) => {
        expect(
          executeCollectionCommand(
            conn,
            {
              schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
              operationId: opId,
              collectionId: alice.collectionId,
              command: {
                type: "note.create",
                payload: {
                  id: noteId,
                  noteTypeId: alice.standardNoteTypeIds.basic,
                  fields: { Front: front, Back: "Back" },
                  tags: [],
                  cards: [
                    {
                      id: cardId,
                      generationKey: basicTpl.id,
                      deckId: alice.defaultDeckId,
                    },
                  ],
                },
              },
            },
            { now },
          ).ok,
        ).toBe(true);
      };

      createCard("note-rated", "card-rated", "Rated card", "op-note-rated");
      createCard("note-manual", "card-manual", "Manual due card", "op-note-manual");
      createCard("note-reset", "card-reset", "Reset card", "op-note-reset");
      createCard("note-rescheduled", "card-rescheduled", "Rescheduled card", "op-note-rescheduled");

      // Make card-rescheduled an older review card (rated 10 days ago, outside rated:1)
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-rate-old",
            collectionId: alice.collectionId,
            command: {
              type: "review.record",
              payload: {
                id: "rev-old-1",
                cardId: "card-rescheduled",
                attemptId: null,
                reviewedAt: now - 10 * 86_400_000,
                studyDay: "2026-06-30",
                kind: "learn",
                rating: 3,
                durationMs: 1200,
                cardStateBefore: "new",
                scheduledDaysBefore: 0,
                elapsedDays: 0,
                stateBefore: {
                  scheduling: createInitialSchedulingState(4),
                  buriedSiblingIds: [],
                  addedLeechTag: false,
                },
                nextScheduling: {
                  ...createInitialSchedulingState(4),
                  state: "review",
                  dueDay: "2026-07-15",
                  reps: 1,
                  scheduledDays: 15,
                  lastReviewAt: now - 10 * 86_400_000,
                  lastReviewStudyDay: "2026-06-30",
                  stability: 15,
                  difficulty: 5,
                },
              },
            },
          },
          { now: now - 10 * 86_400_000 },
        ).ok,
      ).toBe(true);

      // 1. Actually rate card-rated today
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-rate-1",
            collectionId: alice.collectionId,
            command: {
              type: "review.record",
              payload: {
                id: "rev-rated-1",
                cardId: "card-rated",
                attemptId: null,
                reviewedAt: now,
                studyDay: "2026-07-10",
                kind: "learn",
                rating: 3,
                durationMs: 1200,
                cardStateBefore: "new",
                scheduledDaysBefore: 0,
                elapsedDays: 0,
                stateBefore: {
                  scheduling: createInitialSchedulingState(1),
                  buriedSiblingIds: [],
                  addedLeechTag: false,
                },
                nextScheduling: {
                  ...createInitialSchedulingState(1),
                  state: "review",
                  dueDay: "2026-07-15",
                  reps: 1,
                  scheduledDays: 5,
                  lastReviewAt: now,
                  lastReviewStudyDay: "2026-07-10",
                  stability: 5,
                  difficulty: 5,
                },
              },
            },
          },
          { now },
        ).ok,
      ).toBe(true);

      // 2. Apply card.set_due_date today (creates manual review row with rating: null)
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-set-due-1",
            collectionId: alice.collectionId,
            command: {
              type: "card.set_due_date",
              payload: {
                cardIds: ["card-manual"],
                minOffsetDays: 5,
                maxOffsetDays: 5,
                updateInterval: true,
              },
            },
          },
          { now },
        ).ok,
      ).toBe(true);

      // 3. Apply card.reset today (creates manual review row with rating: null)
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-reset-1",
            collectionId: alice.collectionId,
            command: {
              type: "card.reset",
              payload: {
                cardIds: ["card-reset"],
                restoreNewPosition: false,
                resetCounts: true,
              },
            },
          },
          { now },
        ).ok,
      ).toBe(true);

      // 4. Bulk reschedule today (creates rescheduled review row with rating: null for card-rescheduled)
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-reschedule-1",
            collectionId: alice.collectionId,
            command: {
              type: "deck_preset.reschedule_cards",
              payload: {
                presetId: alice.defaultPresetId,
                mode: "memory_state",
              },
            },
          },
          { now },
        ).ok,
      ).toBe(true);

      // Only card-rated should match rated:1 and rated:1:3
      expect(
        evaluateCollectionSearchCardIds(conn, alice.collectionId, "rated:1", now).cardIds,
      ).toEqual(["card-rated"]);
      expect(
        evaluateCollectionSearchCardIds(conn, alice.collectionId, "rated:1:3", now).cardIds,
      ).toEqual(["card-rated"]);
    } finally {
      conn.close();
    }
  });
});
