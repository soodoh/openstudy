import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createInitialSchedulingState,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  type FilteredDeckFilter,
} from "@openstudy/domain";
import { eq } from "drizzle-orm";
import {
  cards,
  ensureUserCollectionSeeded,
  evaluateCollectionSearchCardIds,
  executeCollectionCommand,
  filteredDecks,
  getCollectionOverview,
  listFilteredDeckSummaries,
  migrateDatabase,
  type OpenStudyDatabase,
  openDatabase,
  previewFilteredDeckMatch,
  queryCollectionBrowser,
  user,
} from "./index";

const tempDirs: string[] = [];

function createTestDb(): {
  readonly conn: OpenStudyDatabase;
  readonly userId: string;
  readonly collectionId: string;
  readonly defaultDeckId: string;
  readonly defaultPresetId: string;
  readonly basicNoteTypeId: string;
  readonly basicTemplateId: string;
} {
  const dataDir = mkdtempSync(join(tmpdir(), "openstudy-db-fd-test-"));
  tempDirs.push(dataDir);
  const conn = openDatabase({ dataDir });
  migrateDatabase(conn);

  const now = new Date(Date.UTC(2026, 6, 10, 12, 0, 0));
  const userId = "user-fd-1";
  conn.db
    .insert(user)
    .values({
      id: userId,
      name: "Filtered Tester",
      email: "filtered@example.com",
      emailVerified: true,
      role: "user",
      createdAt: now,
      updatedAt: now,
    })
    .run();

  const seeded = ensureUserCollectionSeeded(conn, userId, {
    now: now.getTime(),
    timezone: "UTC",
  });
  const overview = getCollectionOverview(conn, seeded.collectionId, { now: now.getTime() });
  const basic = overview?.noteTypes.find((nt) => nt.builtInKind === "basic");
  const basicTemplateId = basic?.cardTemplates[0]?.id;
  if (!basic || !basicTemplateId) {
    throw new Error("Expected Basic Note Type and template");
  }

  return {
    conn,
    userId,
    collectionId: seeded.collectionId,
    defaultDeckId: seeded.defaultDeckId,
    defaultPresetId: seeded.defaultPresetId,
    basicNoteTypeId: basic.id,
    basicTemplateId,
  };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const BASE_NOW = Date.UTC(2026, 6, 10, 12, 0, 0); // StudyDay 2026-07-10

function createDeck(
  conn: OpenStudyDatabase,
  collectionId: string,
  id: string,
  name: string,
  presetId: string,
  parentDeckId: string | null = null,
) {
  const res = executeCollectionCommand(
    conn,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: `op-deck-${id}`,
      collectionId,
      command: {
        type: "deck.create",
        payload: { id, parentDeckId, name, presetId },
      },
    },
    { now: BASE_NOW },
  );
  expect(res.ok).toBe(true);
}

function createNoteWithCard(
  conn: OpenStudyDatabase,
  collectionId: string,
  noteTypeId: string,
  templateId: string,
  input: {
    readonly noteId: string;
    readonly cardId: string;
    readonly deckId: string;
    readonly front: string;
    readonly back?: string;
    readonly tags?: readonly string[];
    readonly scheduling?: Partial<ReturnType<typeof createInitialSchedulingState>>;
    readonly now?: number;
  },
) {
  const res = executeCollectionCommand(
    conn,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: `op-note-${input.noteId}`,
      collectionId,
      command: {
        type: "note.create",
        payload: {
          id: input.noteId,
          noteTypeId,
          fields: { Front: input.front, Back: input.back ?? "Answer" },
          tags: input.tags ?? [],
          cards: [
            {
              id: input.cardId,
              generationKey: templateId,
              deckId: input.deckId,
              scheduling: {
                ...createInitialSchedulingState(0),
                ...input.scheduling,
              },
            },
          ],
        },
      },
    },
    { now: input.now ?? BASE_NOW },
  );
  expect(res.ok).toBe(true);
}

describe("@openstudy/db Filtered Decks — migration, lifecycle & Browser search parity", () => {
  test("migrations install an empty filtered_decks table", () => {
    const { conn } = createTestDb();
    try {
      const rows = conn.db.select().from(filteredDecks).all();
      expect(rows).toEqual([]);
    } finally {
      conn.close();
    }
  });

  test("shared search parity: Browser and Filtered Decks evaluate identical Card sets modulo Filtered Deck exclusions (suspended, buried, trashed, already-filtered)", () => {
    const { conn, collectionId, defaultPresetId, basicNoteTypeId, basicTemplateId } =
      createTestDb();
    try {
      createDeck(conn, collectionId, "deck-sci", "Science", defaultPresetId);
      createDeck(conn, collectionId, "deck-bio", "Biology", defaultPresetId, "deck-sci");
      createDeck(conn, collectionId, "deck-hist", "History", defaultPresetId);

      // Eligible cards in Science::Biology
      createNoteWithCard(conn, collectionId, basicNoteTypeId, basicTemplateId, {
        noteId: "n-due-1",
        cardId: "c-due-1",
        deckId: "deck-bio",
        front: "Mitochondria ATP",
        tags: ["exam", "science::cell"],
        scheduling: {
          state: "review",
          dueDay: "2026-07-10",
          scheduledDays: 6,
          stability: 6,
          difficulty: 5,
          reps: 4,
          lapses: 2,
          lastReviewAt: BASE_NOW - 6 * 86_400_000,
          lastReviewStudyDay: "2026-07-04",
        },
      });
      createNoteWithCard(conn, collectionId, basicNoteTypeId, basicTemplateId, {
        noteId: "n-ahead-1",
        cardId: "c-ahead-1",
        deckId: "deck-bio",
        front: "Mitochondria matrix",
        tags: ["exam"],
        scheduling: {
          state: "review",
          dueDay: "2026-07-12",
          scheduledDays: 10,
          stability: 10,
          difficulty: 4.5,
          reps: 5,
          lapses: 0,
          lastReviewAt: BASE_NOW - 2 * 86_400_000,
          lastReviewStudyDay: "2026-07-08",
        },
      });
      createNoteWithCard(conn, collectionId, basicNoteTypeId, basicTemplateId, {
        noteId: "n-new-1",
        cardId: "c-new-1",
        deckId: "deck-bio",
        front: "Chloroplast stroma",
        tags: ["science::plant"],
        scheduling: { state: "new", newPosition: 1 },
      });

      // Excluded from Filtered Decks (but visible in Browser): suspended, currently buried, already in another Filtered Deck
      createNoteWithCard(conn, collectionId, basicNoteTypeId, basicTemplateId, {
        noteId: "n-susp",
        cardId: "c-susp",
        deckId: "deck-bio",
        front: "Mitochondria suspended",
        tags: ["exam"],
        scheduling: {
          state: "review",
          dueDay: "2026-07-10",
          suspended: true,
        },
      });
      createNoteWithCard(conn, collectionId, basicNoteTypeId, basicTemplateId, {
        noteId: "n-buried",
        cardId: "c-buried",
        deckId: "deck-bio",
        front: "Mitochondria buried",
        tags: ["exam"],
        scheduling: {
          state: "review",
          dueDay: "2026-07-10",
          buriedUntilDay: "2026-07-10",
          buryKind: "manual",
        },
      });
      createNoteWithCard(conn, collectionId, basicNoteTypeId, basicTemplateId, {
        noteId: "n-other-fd",
        cardId: "c-other-fd",
        deckId: "deck-bio",
        front: "Mitochondria in another filtered deck",
        tags: ["exam"],
        scheduling: {
          state: "review",
          dueDay: "2026-07-10",
        },
      });
      // Trashed note (excluded from BOTH Browser and Filtered Decks)
      createNoteWithCard(conn, collectionId, basicNoteTypeId, basicTemplateId, {
        noteId: "n-trashed",
        cardId: "c-trashed",
        deckId: "deck-bio",
        front: "Mitochondria trashed",
        tags: ["exam"],
      });
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-trash-n-trashed",
            collectionId,
            command: { type: "note.trash", payload: { id: "n-trashed" } },
          },
          { now: BASE_NOW },
        ).ok,
      ).toBe(true);

      // Record a rating=1 Review on c-due-1 today so rated:1:1 matches it
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-rev-again",
            collectionId,
            command: {
              type: "review.record",
              payload: {
                id: "rev-again-1",
                cardId: "c-due-1",
                attemptId: null,
                reviewedAt: BASE_NOW - 60_000,
                studyDay: "2026-07-10",
                kind: "review",
                rating: 1,
                durationMs: 2000,
                cardStateBefore: "review",
                scheduledDaysBefore: 6,
                elapsedDays: 6,
                stateBefore: {
                  scheduling: {
                    ...createInitialSchedulingState(0),
                    state: "review",
                    dueDay: "2026-07-10",
                    scheduledDays: 6,
                  },
                  buriedSiblingIds: [],
                  addedLeechTag: false,
                },
                nextScheduling: {
                  ...createInitialSchedulingState(0),
                  state: "review",
                  dueDay: "2026-07-10",
                  scheduledDays: 6,
                  stability: 6,
                  difficulty: 5,
                  reps: 4,
                  lapses: 2,
                  lastReviewAt: BASE_NOW - 60_000,
                  lastReviewStudyDay: "2026-07-10",
                },
              },
            },
          },
          { now: BASE_NOW },
        ).ok,
      ).toBe(true);

      // Create another Filtered Deck holding c-other-fd
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-fd-other",
            collectionId,
            command: {
              type: "filtered_deck.create",
              payload: {
                id: "fd-other",
                name: "Other Holder",
                filters: [{ search: '"another filtered deck"', limit: 10, order: "order_due" }],
                reschedule: false,
                buildNow: true,
              },
            },
          },
          { now: BASE_NOW },
        ).ok,
      ).toBe(true);

      const excludedCardIds = new Set(["c-susp", "c-buried", "c-other-fd"]);
      const queries = [
        "deck:Science mito",
        "tag:exam",
        "deck:Science::Biology prop:due<=2",
        "deck:Science rated:1:1",
        "(is:new OR is:due) deck:Science",
      ];

      for (let i = 0; i < queries.length; i += 1) {
        const query = queries[i] ?? "";
        const browserRes = queryCollectionBrowser(conn, collectionId, {
          mode: "cards",
          query,
          now: BASE_NOW,
        });
        expect(browserRes?.valid).toBe(true);
        const browserCardIds = new Set((browserRes?.cards ?? []).map((c) => c.cardId));

        const sharedEval = evaluateCollectionSearchCardIds(conn, collectionId, query, BASE_NOW);
        expect(sharedEval.valid).toBe(true);
        expect(new Set(sharedEval.cardIds)).toEqual(browserCardIds);

        const expectedFilteredIds = new Set(
          [...browserCardIds].filter((id) => !excludedCardIds.has(id)),
        );

        const fdId = `fd-parity-${i}`;
        const createFd = executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: `op-create-${fdId}`,
            collectionId,
            command: {
              type: "filtered_deck.create",
              payload: {
                id: fdId,
                name: `Parity ${i}`,
                filters: [{ search: query, limit: 100, order: "order_due" }],
                reschedule: true,
                buildNow: true,
              },
            },
          },
          { now: BASE_NOW },
        );
        expect(createFd.ok).toBe(true);

        const pulled = conn.db
          .select({ id: cards.id })
          .from(cards)
          .where(eq(cards.filteredDeckId, fdId))
          .all()
          .map((r) => r.id);
        expect(new Set(pulled)).toEqual(expectedFilteredIds);

        // Delete cleanly returns cards to Home Deck for next iteration
        const delFd = executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: `op-del-${fdId}`,
            collectionId,
            command: { type: "filtered_deck.delete", payload: { id: fdId } },
          },
          { now: BASE_NOW },
        );
        expect(delFd.ok).toBe(true);
      }
    } finally {
      conn.close();
    }
  });

  test("2-filter build deduplicates cards, enforces per-filter limits, and Empty/Delete losslessly preserve Home Deck & real due dates", () => {
    const { conn, collectionId, defaultPresetId, basicNoteTypeId, basicTemplateId } =
      createTestDb();
    try {
      createDeck(conn, collectionId, "deck-a", "Anatomy", defaultPresetId);
      createNoteWithCard(conn, collectionId, basicNoteTypeId, basicTemplateId, {
        noteId: "n1",
        cardId: "c1",
        deckId: "deck-a",
        front: "Femur",
        tags: ["bones"],
        scheduling: { state: "review", dueDay: "2026-07-08", scheduledDays: 10, lapses: 5 },
      });
      createNoteWithCard(conn, collectionId, basicNoteTypeId, basicTemplateId, {
        noteId: "n2",
        cardId: "c2",
        deckId: "deck-a",
        front: "Tibia",
        tags: ["bones"],
        scheduling: { state: "review", dueDay: "2026-07-09", scheduledDays: 5, lapses: 1 },
      });
      createNoteWithCard(conn, collectionId, basicNoteTypeId, basicTemplateId, {
        noteId: "n3",
        cardId: "c3",
        deckId: "deck-a",
        front: "Fibula",
        tags: ["bones"],
        scheduling: { state: "new", newPosition: 1 },
      });

      const filters: FilteredDeckFilter[] = [
        { search: "tag:bones is:due", limit: 1, order: "most_lapses" },
        { search: "tag:bones", limit: 2, order: "order_due" },
      ];

      // Live preview before creation: filter 1 picks c1 (limit 1, most lapses), filter 2 picks c2 & c3 (deduping c1)
      const preview = previewFilteredDeckMatch(conn, collectionId, {
        filters,
        now: BASE_NOW,
      });
      expect(preview.valid).toBe(true);
      expect(preview.totalSelectedCount).toBe(3);
      expect(preview.filters[0]?.selectedCount).toBe(1);
      expect(preview.filters[1]?.selectedCount).toBe(2);

      const created = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-fd-2filter",
          collectionId,
          command: {
            type: "filtered_deck.create",
            payload: {
              id: "fd-2f",
              name: "Bones Two-Filter",
              filters,
              reschedule: false,
              buildNow: true,
            },
          },
        },
        { now: BASE_NOW },
      );
      expect(created.ok).toBe(true);

      const pulledRows = conn.db
        .select()
        .from(cards)
        .where(eq(cards.filteredDeckId, "fd-2f"))
        .all()
        .sort((a, b) => (a.filteredOrder ?? 99) - (b.filteredOrder ?? 99));
      expect(pulledRows.map((r) => r.id)).toEqual(["c1", "c2", "c3"]);
      expect(pulledRows.map((r) => r.filteredOrder)).toEqual([0, 1, 2]);
      // Home Deck and real dueDay preserved!
      expect(pulledRows[0]?.deckId).toBe("deck-a");
      expect(pulledRows[0]?.dueDay).toBe("2026-07-08");

      // Overview exposes filteredDecks with accurate counts
      const overview = getCollectionOverview(conn, collectionId, { now: BASE_NOW });
      expect(overview?.filteredDecks).toHaveLength(1);
      expect(overview?.filteredDecks[0]?.totalCards).toBe(3);
      expect(overview?.filteredDecks[0]?.reschedule).toBe(false);

      // Preview while editing excludes its own current filteredDeckId so cards remain counted
      const editPreview = previewFilteredDeckMatch(conn, collectionId, {
        filters,
        excludeFilteredDeckId: "fd-2f",
        now: BASE_NOW,
      });
      expect(editPreview.totalSelectedCount).toBe(3);

      // Empty returns all Cards losslessly to Home Deck
      const emptied = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-fd-empty",
          collectionId,
          command: { type: "filtered_deck.empty", payload: { id: "fd-2f" } },
        },
        { now: BASE_NOW + 1000 },
      );
      expect(emptied.ok).toBe(true);

      const afterEmpty = conn.db.select().from(cards).all();
      for (const row of afterEmpty) {
        expect(row.filteredDeckId).toBeNull();
        expect(row.filteredOrder).toBeNull();
        expect(row.filteredCramDueAt).toBeNull();
      }
      expect(afterEmpty.find((r) => r.id === "c1")?.deckId).toBe("deck-a");
      expect(afterEmpty.find((r) => r.id === "c1")?.dueDay).toBe("2026-07-08");

      // Rebuild pulls them back, then Delete removes the Filtered Deck and returns all cards
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-fd-rebuild",
            collectionId,
            command: { type: "filtered_deck.build", payload: { id: "fd-2f" } },
          },
          { now: BASE_NOW + 2000 },
        ).ok,
      ).toBe(true);
      expect(
        conn.db.select().from(cards).where(eq(cards.filteredDeckId, "fd-2f")).all(),
      ).toHaveLength(3);

      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-fd-delete",
            collectionId,
            command: { type: "filtered_deck.delete", payload: { id: "fd-2f" } },
          },
          { now: BASE_NOW + 3000 },
        ).ok,
      ).toBe(true);

      expect(conn.db.select().from(filteredDecks).all()).toHaveLength(0);
      expect(conn.db.select().from(cards).where(eq(cards.filteredDeckId, "fd-2f")).all()).toEqual(
        [],
      );
    } finally {
      conn.close();
    }
  });

  test("listFilteredDeckSummaries counts buried and suspended pulled Cards while excluding trashed Cards and zeroing after Empty", () => {
    const { conn, collectionId, defaultPresetId, basicNoteTypeId, basicTemplateId } =
      createTestDb();
    try {
      createDeck(conn, collectionId, "deck-held", "Held", defaultPresetId);
      createNoteWithCard(conn, collectionId, basicNoteTypeId, basicTemplateId, {
        noteId: "n-held-buried",
        cardId: "c-held-buried",
        deckId: "deck-held",
        front: "Buried card",
        tags: ["fd-match"],
      });
      createNoteWithCard(conn, collectionId, basicNoteTypeId, basicTemplateId, {
        noteId: "n-held-suspended",
        cardId: "c-held-suspended",
        deckId: "deck-held",
        front: "Suspended card",
        tags: ["fd-match"],
      });
      createNoteWithCard(conn, collectionId, basicNoteTypeId, basicTemplateId, {
        noteId: "n-held-trashed",
        cardId: "c-held-trashed",
        deckId: "deck-held",
        front: "Trashed card",
        tags: ["fd-match"],
      });

      const created = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-fd-held-create",
          collectionId,
          command: {
            type: "filtered_deck.create",
            payload: {
              id: "fd-held",
              name: "Held Only",
              filters: [{ search: "tag:fd-match", limit: 10, order: "order_due" }],
              reschedule: true,
              buildNow: true,
            },
          },
        },
        { now: BASE_NOW },
      );
      expect(created.ok).toBe(true);

      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-fd-held-bury",
            collectionId,
            command: {
              type: "card.bury",
              payload: { cardId: "c-held-buried", scope: "card" },
            },
          },
          { now: BASE_NOW },
        ).ok,
      ).toBe(true);
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-fd-held-suspend",
            collectionId,
            command: {
              type: "card.suspend",
              payload: { cardId: "c-held-suspended", scope: "card" },
            },
          },
          { now: BASE_NOW },
        ).ok,
      ).toBe(true);
      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-fd-held-trash",
            collectionId,
            command: { type: "card.trash", payload: { id: "c-held-trashed" } },
          },
          { now: BASE_NOW },
        ).ok,
      ).toBe(true);

      const summaries = listFilteredDeckSummaries(conn, collectionId, BASE_NOW);
      expect(summaries).toHaveLength(1);
      expect(summaries[0]).toMatchObject({
        id: "fd-held",
        totalCards: 2,
        counts: { newCount: 0, learnCount: 0, dueCount: 0, totalDue: 0 },
        waitingLearningCount: 0,
      });

      expect(
        executeCollectionCommand(
          conn,
          {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: "op-fd-held-empty",
            collectionId,
            command: { type: "filtered_deck.empty", payload: { id: "fd-held" } },
          },
          { now: BASE_NOW + 1000 },
        ).ok,
      ).toBe(true);

      expect(listFilteredDeckSummaries(conn, collectionId, BASE_NOW + 1000)[0]).toMatchObject({
        id: "fd-held",
        totalCards: 0,
        counts: { newCount: 0, learnCount: 0, dueCount: 0, totalDue: 0 },
        waitingLearningCount: 0,
      });
    } finally {
      conn.close();
    }
  });
});
