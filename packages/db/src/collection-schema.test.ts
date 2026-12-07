import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_DECK_PRESET_CONFIG } from "@openstudy/domain";
import {
  attempts,
  cards,
  cardTemplates,
  collections,
  commandReceipts,
  deckPresets,
  decks,
  migrateDatabase,
  notes,
  noteTags,
  noteTypes,
  openDatabase,
  reviews,
  SUPPORTED_SCHEMA_VERSION,
  tags,
  user,
} from "./index";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-db-col-schema-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("@openstudy/db core Collection schema, ADR-0014 partial indexes & isolation", () => {
  test("creates all core Collection tables and ADR-0014 partial indexes", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    try {
      const result = migrateDatabase(conn);
      expect(SUPPORTED_SCHEMA_VERSION).toBeGreaterThanOrEqual(4);
      expect(result.schemaVersion).toBe(SUPPORTED_SCHEMA_VERSION);

      const tables = new Set(
        conn.sqlite
          .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all()
          .map((row) => row.name),
      );

      for (const expectedTable of [
        "collections",
        "deck_presets",
        "decks",
        "note_types",
        "card_templates",
        "notes",
        "tags",
        "note_tags",
        "cards",
        "attempts",
        "reviews",
        "command_receipts",
        "media_assets",
      ]) {
        expect(tables.has(expectedTable)).toBe(true);
      }

      const indexes = conn.sqlite
        .query<{ name: string; tbl_name: string; sql: string | null }, []>(
          "SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL",
        )
        .all();

      const normalizeSql = (s: string | null) =>
        (s ?? "")
          .replace(/[`"]/g, "")
          .replace(/\s*,\s*/g, ",")
          .replace(/\s+/g, " ")
          .toLowerCase();

      // ADR-0014 partial indexes on reviews
      const reviewsStudyDayIdx = indexes.find(
        (idx) =>
          idx.tbl_name === "reviews" &&
          normalizeSql(idx.sql).includes("(collection_id,study_day)") &&
          normalizeSql(idx.sql).includes("where") &&
          normalizeSql(idx.sql).includes("undone_at is null") &&
          !normalizeSql(idx.sql).includes("card_id"),
      );
      expect(reviewsStudyDayIdx).toBeDefined();

      const reviewsCardStudyDayIdx = indexes.find(
        (idx) =>
          idx.tbl_name === "reviews" &&
          normalizeSql(idx.sql).includes("(collection_id,card_id,study_day)") &&
          normalizeSql(idx.sql).includes("where") &&
          normalizeSql(idx.sql).includes("undone_at is null") &&
          normalizeSql(idx.sql).includes("card_id is not null"),
      );
      expect(reviewsCardStudyDayIdx).toBeDefined();

      // ADR-0014 partial indexes on cards
      const cardsDeckIdx = indexes.find(
        (idx) =>
          idx.tbl_name === "cards" &&
          normalizeSql(idx.sql).includes("(collection_id,deck_id,created_at,id)") &&
          normalizeSql(idx.sql).includes("where") &&
          normalizeSql(idx.sql).includes("trashed_at is null"),
      );
      expect(cardsDeckIdx).toBeDefined();

      const cardsDueDayIdx = indexes.find(
        (idx) =>
          idx.tbl_name === "cards" &&
          normalizeSql(idx.sql).includes("(collection_id,due_day)") &&
          normalizeSql(idx.sql).includes("where") &&
          normalizeSql(idx.sql).includes("trashed_at is null") &&
          normalizeSql(idx.sql).includes("suspended = 0"),
      );
      expect(cardsDueDayIdx).toBeDefined();
    } finally {
      conn.close();
    }
  });

  test("enforces strict cross-Collection isolation across Users via SQLite foreign keys", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    try {
      migrateDatabase(conn);
      const now = new Date();
      const nowMs = now.getTime();
      const presetJson = JSON.stringify(DEFAULT_DECK_PRESET_CONFIG);

      // Seed two separate Users & Collections
      for (const label of ["a", "b"]) {
        conn.db
          .insert(user)
          .values({
            id: `usr-${label}`,
            name: `User ${label.toUpperCase()}`,
            email: `${label}@example.com`,
            emailVerified: false,
            role: "user",
            disabledAt: null,
            createdAt: now,
            updatedAt: now,
          })
          .run();

        conn.db
          .insert(collections)
          .values({
            id: `col-${label}`,
            userId: `usr-${label}`,
            timezone: "UTC",
            dayRolloverHour: 4,
            revision: 0,
            createdAt: nowMs,
            updatedAt: nowMs,
          })
          .run();

        conn.db
          .insert(deckPresets)
          .values({
            id: `preset-${label}`,
            collectionId: `col-${label}`,
            name: "Default",
            isDefault: true,
            configJson: presetJson,
            createdAt: nowMs,
            updatedAt: nowMs,
          })
          .run();

        conn.db
          .insert(decks)
          .values({
            id: `deck-${label}`,
            collectionId: `col-${label}`,
            parentDeckId: null,
            name: "Default",
            presetId: `preset-${label}`,
            isDefault: true,
            overridesJson: "{}",
            trashedAt: null,
            createdAt: nowMs,
            updatedAt: nowMs,
          })
          .run();

        conn.db
          .insert(noteTypes)
          .values({
            id: `nt-${label}`,
            collectionId: `col-${label}`,
            name: "Basic",
            kind: "standard",
            builtInKind: "basic",
            css: "",
            fieldsJson: "[]",
            createdAt: nowMs,
            updatedAt: nowMs,
          })
          .run();

        conn.db
          .insert(cardTemplates)
          .values({
            id: `tpl-${label}`,
            collectionId: `col-${label}`,
            noteTypeId: `nt-${label}`,
            name: "Card 1",
            ordinal: 0,
            frontTemplate: "{{Front}}",
            backTemplate: "{{Back}}",
            deckOverrideId: null,
            createdAt: nowMs,
            updatedAt: nowMs,
          })
          .run();

        conn.db
          .insert(notes)
          .values({
            id: `note-${label}`,
            collectionId: `col-${label}`,
            noteTypeId: `nt-${label}`,
            fieldsJson: JSON.stringify({ Front: "Q", Back: "A" }),
            sortFieldNormalized: "q",
            trashedAt: null,
            createdAt: nowMs,
            updatedAt: nowMs,
          })
          .run();

        conn.db
          .insert(tags)
          .values({
            id: `tag-${label}`,
            collectionId: `col-${label}`,
            name: "Vocab",
            nameNormalized: "vocab",
            createdAt: nowMs,
            updatedAt: nowMs,
          })
          .run();

        conn.db
          .insert(cards)
          .values({
            id: `card-${label}`,
            collectionId: `col-${label}`,
            noteId: `note-${label}`,
            generationKey: `tpl-${label}`,
            deckId: `deck-${label}`,
            state: "new",
            dueAt: null,
            dueDay: null,
            newPosition: 0,
            stepIndex: null,
            stability: null,
            difficulty: null,
            reps: 0,
            lapses: 0,
            scheduledDays: null,
            lastReviewAt: null,
            lastReviewStudyDay: null,
            suspended: false,
            buriedUntilDay: null,
            buryKind: null,
            filteredDeckId: null,
            filteredOrder: null,
            filteredCramDueAt: null,
            trashedAt: null,
            createdAt: nowMs,
            updatedAt: nowMs,
          })
          .run();

        conn.db
          .insert(attempts)
          .values({
            id: `att-${label}`,
            collectionId: `col-${label}`,
            cardId: `card-${label}`,
            seed: `card-${label}:0`,
            submittedAnswer: "A",
            gradingResultJson: JSON.stringify({ passed: true, expected: "A", submitted: "A" }),
            createdAt: nowMs,
          })
          .run();
      }

      // 1. Deck in col-b referencing preset in col-a MUST fail
      expect(() =>
        conn.db
          .insert(decks)
          .values({
            id: "deck-cross-preset",
            collectionId: "col-b",
            parentDeckId: null,
            name: "Leak",
            presetId: "preset-a",
            isDefault: false,
            overridesJson: "{}",
            trashedAt: null,
            createdAt: nowMs,
            updatedAt: nowMs,
          })
          .run(),
      ).toThrow();

      // 2. Deck in col-b referencing parentDeck in col-a MUST fail
      expect(() =>
        conn.db
          .insert(decks)
          .values({
            id: "deck-cross-parent",
            collectionId: "col-b",
            parentDeckId: "deck-a",
            name: "LeakSub",
            presetId: "preset-b",
            isDefault: false,
            overridesJson: "{}",
            trashedAt: null,
            createdAt: nowMs,
            updatedAt: nowMs,
          })
          .run(),
      ).toThrow();

      // 3. Note in col-b referencing NoteType in col-a MUST fail
      expect(() =>
        conn.db
          .insert(notes)
          .values({
            id: "note-cross-nt",
            collectionId: "col-b",
            noteTypeId: "nt-a",
            fieldsJson: "{}",
            sortFieldNormalized: "",
            trashedAt: null,
            createdAt: nowMs,
            updatedAt: nowMs,
          })
          .run(),
      ).toThrow();

      // 4. Card in col-b referencing Home Deck in col-a MUST fail
      expect(() =>
        conn.db
          .insert(cards)
          .values({
            id: "card-cross-deck",
            collectionId: "col-b",
            noteId: "note-b",
            generationKey: "tpl-cross",
            deckId: "deck-a",
            state: "new",
            dueAt: null,
            dueDay: null,
            newPosition: 1,
            stepIndex: null,
            stability: null,
            difficulty: null,
            reps: 0,
            lapses: 0,
            scheduledDays: null,
            lastReviewAt: null,
            lastReviewStudyDay: null,
            suspended: false,
            buriedUntilDay: null,
            buryKind: null,
            filteredDeckId: null,
            filteredOrder: null,
            filteredCramDueAt: null,
            trashedAt: null,
            createdAt: nowMs,
            updatedAt: nowMs,
          })
          .run(),
      ).toThrow();

      // 5. NoteTag linking note-b to tag-a MUST fail
      expect(() =>
        conn.db
          .insert(noteTags)
          .values({
            collectionId: "col-b",
            noteId: "note-b",
            tagId: "tag-a",
          })
          .run(),
      ).toThrow();

      // 6. Attempt in col-b referencing card-a MUST fail
      expect(() =>
        conn.db
          .insert(attempts)
          .values({
            id: "att-cross",
            collectionId: "col-b",
            cardId: "card-a",
            seed: "card-a:0",
            submittedAnswer: "A",
            gradingResultJson: "{}",
            createdAt: nowMs,
          })
          .run(),
      ).toThrow();

      // 7. Review in col-b referencing card-a or att-a MUST fail
      expect(() =>
        conn.db
          .insert(reviews)
          .values({
            id: "rev-cross-card",
            collectionId: "col-b",
            cardId: "card-a",
            attemptId: null,
            reviewedAt: nowMs,
            studyDay: "2026-04-20",
            kind: "learn",
            rating: 3,
            durationMs: 1000,
            cardStateBefore: "new",
            scheduledDaysBefore: null,
            elapsedDays: null,
            undoneAt: null,
            stateBeforeJson: "{}",
          })
          .run(),
      ).toThrow();

      expect(() =>
        conn.db
          .insert(reviews)
          .values({
            id: "rev-cross-att",
            collectionId: "col-b",
            cardId: "card-b",
            attemptId: "att-a",
            reviewedAt: nowMs,
            studyDay: "2026-04-20",
            kind: "learn",
            rating: 3,
            durationMs: 1000,
            cardStateBefore: "new",
            scheduledDaysBefore: null,
            elapsedDays: null,
            undoneAt: null,
            stateBeforeJson: "{}",
          })
          .run(),
      ).toThrow();

      // 8. Detached Review (cardId = null) in col-a succeeds (ADR-0004)
      conn.db
        .insert(reviews)
        .values({
          id: "rev-detached",
          collectionId: "col-a",
          cardId: null,
          attemptId: null,
          reviewedAt: nowMs,
          studyDay: "2026-04-20",
          kind: "review",
          rating: 3,
          durationMs: 2500,
          cardStateBefore: "review",
          scheduledDaysBefore: 10,
          elapsedDays: 10,
          undoneAt: null,
          stateBeforeJson: "{}",
        })
        .run();

      // 9. Duplicate case-insensitive tag in same Collection MUST fail
      expect(() =>
        conn.db
          .insert(tags)
          .values({
            id: "tag-dup",
            collectionId: "col-a",
            name: "VOCAB",
            nameNormalized: "vocab",
            createdAt: nowMs,
            updatedAt: nowMs,
          })
          .run(),
      ).toThrow();

      // 10. Command receipts enforce unique (collectionId, operationId) and unique (collectionId, resultingRevision)
      conn.db
        .insert(commandReceipts)
        .values({
          collectionId: "col-a",
          operationId: "op-1",
          commandType: "deck.create",
          commandSchemaVersion: 1,
          baseRevision: 0,
          resultingRevision: 1,
          payloadHash: "abc",
          resultJson: "{}",
          appliedAt: nowMs,
        })
        .run();

      expect(() =>
        conn.db
          .insert(commandReceipts)
          .values({
            collectionId: "col-a",
            operationId: "op-1",
            commandType: "deck.create",
            commandSchemaVersion: 1,
            baseRevision: 0,
            resultingRevision: 2,
            payloadHash: "abc",
            resultJson: "{}",
            appliedAt: nowMs,
          })
          .run(),
      ).toThrow();
    } finally {
      conn.close();
    }
  });
});
