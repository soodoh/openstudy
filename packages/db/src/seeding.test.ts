import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_DAY_ROLLOVER_HOUR,
  DEFAULT_DECK_NAME,
  DEFAULT_DECK_PRESET_CONFIG,
  DEFAULT_DECK_PRESET_NAME,
  DEFAULT_TIMEZONE,
} from "@openstudy/domain";
import { eq } from "drizzle-orm";
import {
  cardTemplates,
  collections,
  deckPresets,
  decks,
  ensureUserCollectionSeeded,
  migrateDatabase,
  noteTypes,
  openDatabase,
  user,
} from "./index";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-db-seed-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function insertUser(conn: ReturnType<typeof openDatabase>, id: string, email: string): void {
  const now = new Date();
  conn.db
    .insert(user)
    .values({
      id,
      name: email,
      email,
      emailVerified: false,
      role: "user",
      disabledAt: null,
      createdAt: now,
      updatedAt: now,
    })
    .run();
}

describe("@openstudy/db per-User Default Collection seeding", () => {
  test("seeds Default Deck Preset, Default Deck, and 4 Standard built-in Note Types idempotently", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    try {
      migrateDatabase(conn);
      insertUser(conn, "usr-1", "alice@example.com");

      const first = ensureUserCollectionSeeded(conn, "usr-1", {
        timezone: "America/New_York",
      });
      expect(first.seeded).toBe(true);

      const col = conn.db
        .select()
        .from(collections)
        .where(eq(collections.id, first.collectionId))
        .get();
      expect(col).toBeDefined();
      expect(col?.userId).toBe("usr-1");
      expect(col?.timezone).toBe("America/New_York");
      expect(col?.dayRolloverHour).toBe(DEFAULT_DAY_ROLLOVER_HOUR);
      expect(col?.revision).toBe(0);

      const presets = conn.db
        .select()
        .from(deckPresets)
        .where(eq(deckPresets.collectionId, first.collectionId))
        .all();
      expect(presets).toHaveLength(1);
      expect(presets[0]?.id).toBe(first.defaultPresetId);
      expect(presets[0]?.name).toBe(DEFAULT_DECK_PRESET_NAME);
      expect(presets[0]?.isDefault).toBe(true);
      expect(JSON.parse(presets[0]?.configJson ?? "{}")).toEqual(DEFAULT_DECK_PRESET_CONFIG);

      const deckRows = conn.db
        .select()
        .from(decks)
        .where(eq(decks.collectionId, first.collectionId))
        .all();
      expect(deckRows).toHaveLength(1);
      expect(deckRows[0]?.id).toBe(first.defaultDeckId);
      expect(deckRows[0]?.name).toBe(DEFAULT_DECK_NAME);
      expect(deckRows[0]?.parentDeckId).toBeNull();
      expect(deckRows[0]?.presetId).toBe(first.defaultPresetId);
      expect(deckRows[0]?.isDefault).toBe(true);

      const ntRows = conn.db
        .select()
        .from(noteTypes)
        .where(eq(noteTypes.collectionId, first.collectionId))
        .all();
      expect(ntRows).toHaveLength(4);
      expect(ntRows.map((nt) => nt.name).sort()).toEqual([
        "Basic",
        "Basic (and reversed card)",
        "Basic (optional reversed card)",
        "Basic (type in the answer)",
      ]);

      const tplRows = conn.db
        .select()
        .from(cardTemplates)
        .where(eq(cardTemplates.collectionId, first.collectionId))
        .all();
      // Basic (1) + Reversed (2) + Optional Reversed (2) + Type-in (1) = 6 templates
      expect(tplRows).toHaveLength(6);

      // Second call is strictly idempotent: returns exact same IDs, no duplicate rows
      const second = ensureUserCollectionSeeded(conn, "usr-1", { timezone: "Asia/Tokyo" });
      expect(second.seeded).toBe(false);
      expect(second.collectionId).toBe(first.collectionId);
      expect(second.defaultPresetId).toBe(first.defaultPresetId);
      expect(second.defaultDeckId).toBe(first.defaultDeckId);
      expect(second.standardNoteTypeIds).toEqual(first.standardNoteTypeIds);

      // Preferences preserved on idempotent re-run
      const colAfter = conn.db
        .select()
        .from(collections)
        .where(eq(collections.id, first.collectionId))
        .get();
      expect(colAfter?.timezone).toBe("America/New_York");
      expect(conn.db.select().from(deckPresets).all()).toHaveLength(1);
      expect(conn.db.select().from(decks).all()).toHaveLength(1);
      expect(conn.db.select().from(noteTypes).all()).toHaveLength(4);
      expect(conn.db.select().from(cardTemplates).all()).toHaveLength(6);
    } finally {
      conn.close();
    }
  });

  test("creates completely isolated per-User rows with zero shared IDs and falls back on invalid timezone", () => {
    const conn = openDatabase({ dataDir: createTempDir() });
    try {
      migrateDatabase(conn);
      insertUser(conn, "usr-a", "a@example.com");
      insertUser(conn, "usr-b", "b@example.com");

      const seedA = ensureUserCollectionSeeded(conn, "usr-a", { timezone: "Not/A_Zone" });
      const seedB = ensureUserCollectionSeeded(conn, "usr-b");

      const colA = conn.db
        .select()
        .from(collections)
        .where(eq(collections.id, seedA.collectionId))
        .get();
      expect(colA?.timezone).toBe(DEFAULT_TIMEZONE);

      // Zero shared IDs between User A and User B
      expect(seedA.collectionId).not.toBe(seedB.collectionId);
      expect(seedA.defaultPresetId).not.toBe(seedB.defaultPresetId);
      expect(seedA.defaultDeckId).not.toBe(seedB.defaultDeckId);
      expect(seedA.standardNoteTypeIds.basic).not.toBe(seedB.standardNoteTypeIds.basic);
      expect(seedA.standardNoteTypeIds.basic_reversed).not.toBe(
        seedB.standardNoteTypeIds.basic_reversed,
      );
      expect(seedA.standardNoteTypeIds.basic_optional_reversed).not.toBe(
        seedB.standardNoteTypeIds.basic_optional_reversed,
      );
      expect(seedA.standardNoteTypeIds.basic_type_in).not.toBe(
        seedB.standardNoteTypeIds.basic_type_in,
      );

      // Mutating User A's Basic Note Type does NOT affect User B's Basic Note Type
      conn.db
        .update(noteTypes)
        .set({ name: "My Custom Basic" })
        .where(eq(noteTypes.id, seedA.standardNoteTypeIds.basic))
        .run();

      const userBBasic = conn.db
        .select()
        .from(noteTypes)
        .where(eq(noteTypes.id, seedB.standardNoteTypeIds.basic))
        .get();
      expect(userBBasic?.name).toBe("Basic");
    } finally {
      conn.close();
    }
  });
});
