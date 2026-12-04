import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createInitialSchedulingState,
  DEFAULT_DECK_PRESET_CONFIG,
  DOMAIN_COMMAND_SCHEMA_VERSION,
} from "@openstudy/domain";
import { type OpenStudyDatabase, openDatabase } from "./client";
import {
  findDuplicateNotesBySortField,
  getCollectionOverview,
  getNoteTypeById,
} from "./collection-queries";
import { executeCollectionCommand } from "./commands";
import { migrateDatabase } from "./migrations";
import { user } from "./schema";
import { ensureUserCollectionSeeded } from "./seeding";

const tempDirs: string[] = [];
const openDbs: OpenStudyDatabase[] = [];

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function createTestDb() {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-queries-"));
  tempDirs.push(dir);
  const connection = openDatabase({ dataDir: dir });
  openDbs.push(connection);
  migrateDatabase(connection);
  return connection;
}

function insertUser(connection: OpenStudyDatabase, id: string, email: string) {
  const now = new Date();
  connection.db
    .insert(user)
    .values({
      id,
      name: `User ${id}`,
      email,
      emailVerified: true,
      role: "user",
      disabledAt: null,
      createdAt: now,
      updatedAt: now,
    })
    .run();
}

describe("collection-queries", () => {
  it("hydrates CollectionOverview with hierarchical Decks, rolled-up counts, 4 Standard Note Types, and tags", () => {
    const db = createTestDb();
    insertUser(db, "u1", "u1@example.com");
    const seeded = ensureUserCollectionSeeded(db, "u1", { timezone: "UTC", dayRolloverHour: 4 });
    const now = Date.UTC(2026, 5, 15, 12, 0, 0); // studyDay = 2026-06-15

    // Create a tighter parent preset (newPerDay=2) and nested decks: Languages -> Japanese
    expect(
      executeCollectionCommand(db, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-preset-1",
        collectionId: seeded.collectionId,
        command: {
          type: "deck_preset.create",
          payload: {
            id: "preset-tight",
            name: "Tight",
            config: { ...DEFAULT_DECK_PRESET_CONFIG, newPerDay: 2 },
          },
        },
      }).ok,
    ).toBe(true);

    expect(
      executeCollectionCommand(db, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-deck-parent",
        collectionId: seeded.collectionId,
        command: {
          type: "deck.create",
          payload: {
            id: "deck-lang",
            parentDeckId: null,
            name: "Languages",
            presetId: "preset-tight",
          },
        },
      }).ok,
    ).toBe(true);

    expect(
      executeCollectionCommand(db, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-deck-child",
        collectionId: seeded.collectionId,
        command: {
          type: "deck.create",
          payload: {
            id: "deck-jp",
            parentDeckId: "deck-lang",
            name: "Japanese",
            presetId: seeded.defaultPresetId,
          },
        },
      }).ok,
    ).toBe(true);

    // Add 3 new cards + 1 learning card + 1 due review card in child deck Japanese
    expect(
      executeCollectionCommand(db, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-note-1",
        collectionId: seeded.collectionId,
        command: {
          type: "note.create",
          payload: {
            id: "note-1",
            noteTypeId: seeded.standardNoteTypeIds.basic,
            fields: { Front: "<b>Neko</b>", Back: "Cat" },
            tags: ["languages::japanese", "jlpt::n5"],
            cards: [
              { id: "c-new-1", generationKey: "t1", deckId: "deck-jp" },
              { id: "c-new-2", generationKey: "t2", deckId: "deck-jp" },
              { id: "c-new-3", generationKey: "t3", deckId: "deck-jp" },
              {
                id: "c-learn-1",
                generationKey: "t4",
                deckId: "deck-jp",
                scheduling: {
                  ...createInitialSchedulingState(0),
                  state: "learning",
                  dueAt: now,
                  dueDay: null,
                },
              },
              {
                id: "c-due-1",
                generationKey: "t5",
                deckId: "deck-jp",
                scheduling: {
                  ...createInitialSchedulingState(0),
                  state: "review",
                  dueDay: "2026-06-15",
                  reps: 2,
                  stability: 4.5,
                  difficulty: 5.0,
                },
              },
            ],
          },
        },
      }).ok,
    ).toBe(true);

    const overview = getCollectionOverview(db, seeded.collectionId, { now });
    expect(overview).not.toBeNull();
    expect(overview?.studyDay).toBe("2026-06-15");
    expect(overview?.noteTypes).toHaveLength(4);
    expect(overview?.tags).toEqual(["jlpt::n5", "languages::japanese"]);

    const langDeck = overview?.decks.find((d) => d.id === "deck-lang");
    const jpDeck = overview?.decks.find((d) => d.id === "deck-jp");
    expect(langDeck?.path).toBe("Languages");
    expect(langDeck?.depth).toBe(0);
    expect(langDeck?.hasChildren).toBe(true);
    // Parent newPerDay=2 clamps both parent and child Japanese to newCount=2
    expect(langDeck?.counts).toEqual({
      newCount: 2,
      learnCount: 1,
      dueCount: 1,
      totalCards: 5,
    });
    expect(jpDeck?.path).toBe("Languages::Japanese");
    expect(jpDeck?.depth).toBe(1);
    expect(jpDeck?.counts).toEqual({
      newCount: 2,
      learnCount: 1,
      dueCount: 1,
      totalCards: 5,
    });

    // Hydrates NoteType with fields & cardTemplates
    const basicType = getNoteTypeById(db, seeded.collectionId, seeded.standardNoteTypeIds.basic);
    expect(basicType?.name).toBe("Basic");
    expect(basicType?.fields.map((f) => f.name)).toEqual(["Front", "Back"]);
    expect(basicType?.cardTemplates).toHaveLength(1);
  });

  it("detects advisory duplicates by normalized sort field scoped to (collectionId, noteTypeId) and ignores trashed Notes", () => {
    const db = createTestDb();
    insertUser(db, "u1", "u1@example.com");
    insertUser(db, "u2", "u2@example.com");
    const seed1 = ensureUserCollectionSeeded(db, "u1");
    const seed2 = ensureUserCollectionSeeded(db, "u2");

    expect(
      executeCollectionCommand(db, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-n1",
        collectionId: seed1.collectionId,
        command: {
          type: "note.create",
          payload: {
            id: "note-a",
            noteTypeId: seed1.standardNoteTypeIds.basic,
            fields: { Front: "<b>Capital of   Japan</b>", Back: "Tokyo" },
            tags: [],
            cards: [{ id: "card-a", generationKey: "t1", deckId: seed1.defaultDeckId }],
          },
        },
      }).ok,
    ).toBe(true);

    // Matches with normalized HTML / case / whitespace
    const match = findDuplicateNotesBySortField(
      db,
      seed1.collectionId,
      seed1.standardNoteTypeIds.basic,
      "  capital of japan ",
    );
    expect(match.isDuplicate).toBe(true);
    expect(match.matchingCount).toBe(1);
    expect(match.matchingNoteIds).toEqual(["note-a"]);

    // Different Note Type does NOT match
    const otherType = findDuplicateNotesBySortField(
      db,
      seed1.collectionId,
      seed1.standardNoteTypeIds.basic_reversed,
      "Capital of Japan",
    );
    expect(otherType.isDuplicate).toBe(false);

    // Different Collection (User isolation) does NOT match
    const otherUser = findDuplicateNotesBySortField(
      db,
      seed2.collectionId,
      seed2.standardNoteTypeIds.basic,
      "Capital of Japan",
    );
    expect(otherUser.isDuplicate).toBe(false);

    // Trashed Note does NOT trigger duplicate warning
    expect(
      executeCollectionCommand(db, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-trash-a",
        collectionId: seed1.collectionId,
        command: { type: "note.trash", payload: { id: "note-a" } },
      }).ok,
    ).toBe(true);

    const afterTrash = findDuplicateNotesBySortField(
      db,
      seed1.collectionId,
      seed1.standardNoteTypeIds.basic,
      "Capital of Japan",
    );
    expect(afterTrash.isDuplicate).toBe(false);
  });
});
