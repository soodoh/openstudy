import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DOMAIN_COMMAND_SCHEMA_VERSION } from "@openstudy/domain";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import {
  account,
  checkDatabaseReadiness,
  DEFAULT_MIGRATIONS_FOLDER,
  executeCollectionCommand,
  getCollectionByUserId,
  getCollectionOverview,
  instanceMetadata,
  invitation,
  loadMigrationManifest,
  loadReviewById,
  MigrationError,
  migrateDatabase,
  openDatabase,
  runOfflineMigration,
  SchemaCompatibilityError,
  SUPPORTED_SCHEMA_VERSION,
  session,
  user,
  verification,
  verifySchemaCompatibility,
} from "./index";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-db-mig-test-"));
  tempDirs.push(dir);
  return dir;
}

function createMigrationsCopyWithExtra(suffix: string, sqlBody: string): string {
  const migrationsDir = join(createTempDir(), "drizzle");
  cpSync(DEFAULT_MIGRATIONS_FOLDER, migrationsDir, { recursive: true });

  const journalPath = join(migrationsDir, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
    version: string;
    dialect: string;
    entries: Array<{
      idx: number;
      version: string;
      when: number;
      tag: string;
      breakpoints: boolean;
    }>;
  };
  const lastEntry = journal.entries.at(-1);
  const nextIdx = (lastEntry?.idx ?? -1) + 1;
  const tag = `${String(nextIdx).padStart(4, "0")}_${suffix}`;
  journal.entries.push({
    idx: nextIdx,
    version: "6",
    when: (lastEntry?.when ?? Date.now()) + 1000,
    tag,
    breakpoints: true,
  });
  writeFileSync(journalPath, JSON.stringify(journal, null, 2));
  writeFileSync(join(migrationsDir, `${tag}.sql`), sqlBody);
  return migrationsDir;
}

/** Inserts through raw SQL: the current models have columns a legacy schema lacks. */
function insertLegacyUser(conn: ReturnType<typeof openDatabase>): void {
  conn.sqlite.run(
    "INSERT INTO user (id, name, email, created_at, updated_at) VALUES ('legacy-user', 'Legacy User', 'legacy@example.test', 1000, 1000)",
  );
}

/** A Collection on the default time zone with only the rows these tests need, as `insertLegacyUser`. */
function insertLegacyCollection(conn: ReturnType<typeof openDatabase>) {
  const ids = {
    collectionId: "legacy-collection",
    defaultDeckId: "legacy-deck",
    clozeNoteTypeId: "legacy-cloze",
  };
  conn.sqlite.run(
    "INSERT INTO collections (id, user_id, created_at, updated_at) VALUES (?, 'legacy-user', 1000, 1000)",
    [ids.collectionId],
  );
  conn.sqlite.run(
    "INSERT INTO deck_presets (id, collection_id, name, is_default, config_json, created_at, updated_at) VALUES ('legacy-preset', ?, 'Default', 1, '{}', 1000, 1000)",
    [ids.collectionId],
  );
  conn.sqlite.run(
    "INSERT INTO decks (id, collection_id, name, preset_id, is_default, created_at, updated_at) VALUES (?, ?, 'Default', 'legacy-preset', 1, 1000, 1000)",
    [ids.defaultDeckId, ids.collectionId],
  );
  conn.sqlite.run(
    "INSERT INTO note_types (id, collection_id, name, kind, built_in_kind, css, fields_json, created_at, updated_at) VALUES (?, ?, 'Cloze', 'cloze', 'cloze', '', '[]', 1000, 1000)",
    [ids.clozeNoteTypeId, ids.collectionId],
  );
  return ids;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("@openstudy/db migrations & schema compatibility", () => {
  test("opens an ephemeral SQLite DB with WAL and foreign keys, and applies forward migrations", () => {
    const dataDir = createTempDir();
    const conn = openDatabase({ dataDir });

    try {
      const journalMode = conn.sqlite
        .query<{ journal_mode: string }, []>("PRAGMA journal_mode")
        .get();
      const foreignKeys = conn.sqlite
        .query<{ foreign_keys: number }, []>("PRAGMA foreign_keys")
        .get();
      expect(journalMode?.journal_mode.toLowerCase()).toBe("wal");
      expect(foreignKeys?.foreign_keys).toBe(1);

      const result = migrateDatabase(conn);
      expect(SUPPORTED_SCHEMA_VERSION).toBe(loadMigrationManifest().entries.length);
      expect(result.appliedCount).toBeGreaterThan(0);
      expect(result.schemaVersion).toBe(SUPPORTED_SCHEMA_VERSION);

      const rows = conn.db.select().from(instanceMetadata).all();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.id).toBe(1);
      expect(rows[0]?.schemaVersion).toBe(SUPPORTED_SCHEMA_VERSION);

      expect(checkDatabaseReadiness(conn)).toEqual({ ok: true });
    } finally {
      conn.close();
    }
  });

  test("forward migrations are idempotent across repeated runs and preserve instance metadata", () => {
    const dataDir = createTempDir();
    const conn = openDatabase({ dataDir });

    try {
      const first = migrateDatabase(conn);
      expect(first.appliedCount).toBeGreaterThan(0);

      const createdAtBefore = conn.db.select().from(instanceMetadata).all()[0]?.createdAt;

      const second = migrateDatabase(conn);
      expect(second.appliedCount).toBe(0);
      expect(second.schemaVersion).toBe(SUPPORTED_SCHEMA_VERSION);

      const createdAtAfter = conn.db.select().from(instanceMetadata).all()[0]?.createdAt;
      expect(createdAtAfter?.getTime()).toBe(createdAtBefore?.getTime());
    } finally {
      conn.close();
    }
  });

  test("upgrades a populated v8 Collection without losing native Review snapshots", () => {
    const legacyFolder = join(createTempDir(), "drizzle");
    cpSync(DEFAULT_MIGRATIONS_FOLDER, legacyFolder, { recursive: true });
    const journalPath = join(legacyFolder, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: unknown[] };
    journal.entries = journal.entries.slice(0, 8);
    writeFileSync(journalPath, JSON.stringify(journal));
    const conn = openDatabase({ dataDir: createTempDir() });
    try {
      migrate(conn.db, { migrationsFolder: legacyFolder });
      conn.sqlite.run(
        "INSERT INTO instance_metadata(id, schema_version, created_at, updated_at) VALUES (1, 8, 1000, 1000)",
      );
      conn.sqlite.exec("PRAGMA user_version = 8");
      insertLegacyUser(conn);
      insertLegacyCollection(conn);
      const prior = getCollectionByUserId(conn, "legacy-user");
      if (!prior) throw new Error("Expected legacy Collection");
      conn.sqlite.run(
        `INSERT INTO reviews (id, collection_id, reviewed_at, study_day, kind, rating, duration_ms,
           card_state_before, state_before_json) VALUES ('native-detached-review', ?, 1000,
           '1970-01-01', 'review', 3, 200, 'review', ?)`,
        [prior.id, JSON.stringify({ buriedSiblingIds: ["peer"], addedLeechTag: true })],
      );

      expect(migrateDatabase(conn).appliedCount).toBe(SUPPORTED_SCHEMA_VERSION - 8);
      expect(getCollectionByUserId(conn, "legacy-user")).toEqual({
        ...prior,
        timezoneAutomatic: true,
      });
      // Existing Users aren't asked to choose a time zone, and switch to Automatic.
      expect(getCollectionOverview(conn, prior.id)?.timezoneAwaitingChoice).toBe(false);
      expect(loadReviewById(conn, prior.id, "native-detached-review")).toMatchObject({
        cardId: null,
        rating: 3,
        stateBefore: { buriedSiblingIds: ["peer"], addedLeechTag: true },
      });
      const tables = conn.sqlite
        .query<{ name: string }, []>(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'anki_%' ORDER BY name",
        )
        .all();
      expect(tables.map(({ name }) => name)).toEqual([
        "anki_card_provenance",
        "anki_deck_provenance",
        "anki_import_baselines",
        "anki_import_sessions",
        "anki_note_provenance",
        "anki_note_type_provenance",
        "anki_preset_provenance",
        "anki_review_provenance",
      ]);
      expect(conn.sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      conn.close();
    }
  });

  /** Migrates to the schema before the time zone move, with one Collection on `timezone`. */
  function preMoveInstance(timezone: string) {
    const legacyFolder = join(createTempDir(), "drizzle");
    cpSync(DEFAULT_MIGRATIONS_FOLDER, legacyFolder, { recursive: true });
    const journalPath = join(legacyFolder, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: unknown[] };
    journal.entries = journal.entries.slice(0, 22);
    writeFileSync(journalPath, JSON.stringify(journal));
    const conn = openDatabase({ dataDir: createTempDir() });
    migrate(conn.db, { migrationsFolder: legacyFolder });
    conn.sqlite.run(
      "INSERT INTO instance_metadata(id, schema_version, created_at, updated_at) VALUES (1, 22, 1000, 1000)",
    );
    conn.sqlite.exec("PRAGMA user_version = 22");
    insertLegacyUser(conn);
    const { collectionId } = insertLegacyCollection(conn);
    conn.sqlite.run("UPDATE collections SET timezone = ?", [timezone]);
    const save = (timezone: string, operationId: string = crypto.randomUUID()) =>
      executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId,
        collectionId,
        command: { type: "collection.update_preferences", payload: { timezone } },
      });
    return {
      conn,
      collectionId,
      save,
      collection: () => getCollectionByUserId(conn, "legacy-user"),
    };
  }

  test("an upgrade moves a Collection on UTC to the server's time zone once", () => {
    const { conn, save, collection } = preMoveInstance("UTC");
    try {
      migrateDatabase(conn, { serverTimezone: "America/Los_Angeles" });
      // A new revision, so browsers and offline replicas pull the change.
      expect(collection()).toMatchObject({ timezone: "America/Los_Angeles", revision: 1 });
      const moveReceipt = conn.sqlite
        .query<{ operation_id: string; replica_changes_json: string }, []>(
          "SELECT operation_id, replica_changes_json FROM command_receipts WHERE resulting_revision = 1",
        )
        .get();
      expect(moveReceipt?.operation_id).toMatch(/^server-timezone-move:[0-9a-f-]{36}$/);
      expect(JSON.parse(moveReceipt?.replica_changes_json ?? "null")).toMatchObject({
        collection: true,
        timezoneChange: { by: "server-move", timezone: "America/Los_Angeles" },
      });

      expect(save("UTC").ok).toBe(true);
      migrateDatabase(conn, { serverTimezone: "America/Los_Angeles" });
      expect(collection()).toMatchObject({ timezone: "UTC", revision: 2 });
    } finally {
      conn.close();
    }
  });

  test("upgrading from schema 23 switches existing Collections to Automatic while keeping their time zone", () => {
    const legacyFolder = join(createTempDir(), "drizzle");
    cpSync(DEFAULT_MIGRATIONS_FOLDER, legacyFolder, { recursive: true });
    const journalPath = join(legacyFolder, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: unknown[] };
    journal.entries = journal.entries.slice(0, 23);
    writeFileSync(journalPath, JSON.stringify(journal));
    const conn = openDatabase({ dataDir: createTempDir() });
    try {
      migrate(conn.db, { migrationsFolder: legacyFolder });
      conn.sqlite.run(
        "INSERT INTO instance_metadata(id, schema_version, created_at, updated_at) VALUES (1, 23, 1000, 1000)",
      );
      conn.sqlite.exec("PRAGMA user_version = 23");
      insertLegacyUser(conn);
      const { collectionId } = insertLegacyCollection(conn);
      conn.sqlite.run("UPDATE collections SET timezone = 'America/New_York' WHERE id = ?", [
        collectionId,
      ]);

      expect(migrateDatabase(conn).appliedCount).toBe(SUPPORTED_SCHEMA_VERSION - 23);
      expect(getCollectionByUserId(conn, "legacy-user")).toMatchObject({
        timezone: "America/New_York",
        timezoneAutomatic: true,
      });
    } finally {
      conn.close();
    }
  });

  test("an upgrade still moves a UTC Collection that already used the predictable move operation ID", () => {
    const mismatched = preMoveInstance("UTC");
    try {
      migrateDatabase(mismatched.conn);
      expect(
        executeCollectionCommand(mismatched.conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "server-timezone-move:America/Los_Angeles",
          collectionId: mismatched.collectionId,
          command: { type: "collection.update_preferences", payload: { dayRolloverHour: 5 } },
        }).ok,
      ).toBe(true);
      mismatched.conn.sqlite.run("UPDATE instance_metadata SET schema_version = 22");
      migrateDatabase(mismatched.conn, { serverTimezone: "America/Los_Angeles" });
      expect(mismatched.collection()).toMatchObject({
        timezone: "America/Los_Angeles",
        dayRolloverHour: 5,
        revision: 2,
      });
    } finally {
      mismatched.conn.close();
    }

    const replayed = preMoveInstance("UTC");
    try {
      migrateDatabase(replayed.conn);
      expect(
        replayed.save("America/Los_Angeles", "server-timezone-move:America/Los_Angeles").ok,
      ).toBe(true);
      expect(replayed.save("UTC").ok).toBe(true);
      replayed.conn.sqlite.run("UPDATE instance_metadata SET schema_version = 22");
      migrateDatabase(replayed.conn, { serverTimezone: "America/Los_Angeles" });
      expect(replayed.collection()).toMatchObject({
        timezone: "America/Los_Angeles",
        revision: 3,
      });
    } finally {
      replayed.conn.close();
    }
  });

  test("an upgrade leaves UTC in place without a usable server time zone, and other time zones always", () => {
    for (const [timezone, serverTimezone] of [
      ["UTC", undefined],
      ["UTC", ""],
      ["UTC", "Mars/Olympus_Mons"],
      ["UTC", "UTC"],
      ["UTC", "Etc/UTC"],
      ["Asia/Tokyo", "America/Los_Angeles"],
    ] as const) {
      const { conn, collection } = preMoveInstance(timezone);
      try {
        migrateDatabase(conn, { serverTimezone });
        expect(collection()).toMatchObject({ timezone, revision: 0 });
        expect(checkDatabaseReadiness(conn)).toEqual({ ok: true });
        // Setting TZ after the upgrade is too late: UTC may be a choice by then.
        migrateDatabase(conn, { serverTimezone: "Europe/Paris" });
        expect(collection()).toMatchObject({ timezone, revision: 0 });
      } finally {
        conn.close();
      }
    }
  });

  test("the offline migration CLI moves Collections to its own TZ", () => {
    const { conn, collection } = preMoveInstance("UTC");
    try {
      runOfflineMigration({ OPENSTUDY_DATA_DIR: conn.paths.dataDir, TZ: "Europe/Paris" });
      expect(collection()).toMatchObject({ timezone: "Europe/Paris" });
    } finally {
      conn.close();
    }
  });

  test("backfills surviving Anki Card generation keys without treating legacy observations as complete", () => {
    const legacyFolder = join(createTempDir(), "drizzle");
    cpSync(DEFAULT_MIGRATIONS_FOLDER, legacyFolder, { recursive: true });
    const journalPath = join(legacyFolder, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: unknown[] };
    journal.entries = journal.entries.slice(0, 11);
    writeFileSync(journalPath, JSON.stringify(journal));
    const conn = openDatabase({ dataDir: createTempDir() });
    try {
      migrate(conn.db, { migrationsFolder: legacyFolder });
      conn.sqlite.run(
        "INSERT INTO instance_metadata (id, schema_version, created_at, updated_at) VALUES (1, 11, 1000, 1000)",
      );
      conn.sqlite.exec("PRAGMA user_version = 11");
      insertLegacyUser(conn);
      const { collectionId, defaultDeckId, clozeNoteTypeId } = insertLegacyCollection(conn);
      conn.sqlite.run(
        "INSERT INTO notes (id, collection_id, note_type_id, fields_json, created_at, updated_at) VALUES ('note', ?, ?, '{}', 1000, 1000)",
        [collectionId, clozeNoteTypeId],
      );
      for (const key of ["c1", "c2", "c3"])
        conn.sqlite.run(
          "INSERT INTO cards (id, collection_id, note_id, generation_key, deck_id, created_at, updated_at) VALUES (?, ?, 'note', ?, ?, 1000, 1000)",
          [key, collectionId, key, defaultDeckId],
        );
      conn.sqlite.run("INSERT INTO anki_note_provenance VALUES (?, 'guid', 'note', '{}')", [
        collectionId,
      ]);
      for (const key of ["c1", "c2"])
        conn.sqlite.run("INSERT INTO anki_card_provenance VALUES (?, 'guid', ?, ?, ?)", [
          collectionId,
          key,
          key,
          key,
        ]);

      expect(migrateDatabase(conn).appliedCount).toBe(SUPPORTED_SCHEMA_VERSION - 11);
      expect(
        conn.sqlite
          .query(`SELECT observed_card_generation_keys_json AS keys,
            card_generation_observations_complete AS complete FROM anki_note_provenance`)
          .get(),
      ).toEqual({ keys: '["c1","c2"]', complete: 0 });
      expect(conn.sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      conn.close();
    }
  });

  test("fails closed on an unmigrated database without mutating schema state", () => {
    const dataDir = createTempDir();
    const conn = openDatabase({ dataDir });

    try {
      expect(() => verifySchemaCompatibility(conn)).toThrow(SchemaCompatibilityError);
      expect(checkDatabaseReadiness(conn)).toEqual({ ok: false, code: "SCHEMA_UNINITIALIZED" });

      const tables = conn.sqlite
        .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all();
      expect(tables).toHaveLength(0);
    } finally {
      conn.close();
    }
  });

  test("refuses to migrate or become ready when __drizzle_migrations has a newer unknown migration", () => {
    const dataDir = createTempDir();
    const conn = openDatabase({ dataDir });

    try {
      migrateDatabase(conn);
      conn.sqlite
        .query("INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)")
        .run("future-release-migration-hash", Date.now() + 10_000_000);

      expect(() => verifySchemaCompatibility(conn)).toThrow(SchemaCompatibilityError);
      expect(() => migrateDatabase(conn)).toThrow(SchemaCompatibilityError);
      expect(checkDatabaseReadiness(conn)).toEqual({
        ok: false,
        code: "SCHEMA_NEWER_OR_INCOMPATIBLE",
      });
    } finally {
      conn.close();
    }
  });

  test("refuses to migrate or become ready when schema_version is newer than supported", () => {
    const dataDir = createTempDir();
    const conn = openDatabase({ dataDir });

    try {
      migrateDatabase(conn);
      conn.sqlite
        .query("UPDATE instance_metadata SET schema_version = ? WHERE id = 1")
        .run(SUPPORTED_SCHEMA_VERSION + 1);

      expect(() => verifySchemaCompatibility(conn)).toThrow(SchemaCompatibilityError);
      expect(() => migrateDatabase(conn)).toThrow(SchemaCompatibilityError);
      expect(checkDatabaseReadiness(conn)).toEqual({
        ok: false,
        code: "SCHEMA_NEWER_THAN_SUPPORTED",
      });
    } finally {
      conn.close();
    }
  });

  test("refuses when PRAGMA user_version is newer than supported", () => {
    const dataDir = createTempDir();
    const conn = openDatabase({ dataDir });

    try {
      migrateDatabase(conn);
      conn.sqlite.exec(`PRAGMA user_version = ${SUPPORTED_SCHEMA_VERSION + 5}`);

      expect(() => verifySchemaCompatibility(conn)).toThrow(SchemaCompatibilityError);
      expect(() => migrateDatabase(conn)).toThrow(SchemaCompatibilityError);
    } finally {
      conn.close();
    }
  });

  test("rolls back and throws MigrationError if a migration SQL statement fails", () => {
    const dataDir = createTempDir();
    const brokenMigrationsDir = createMigrationsCopyWithExtra(
      "broken_migration",
      "CREATE TABLE temp_partial (id integer);\n--> statement-breakpoint\nTHIS IS INVALID SQL;",
    );

    const conn = openDatabase({ dataDir });
    try {
      expect(() => migrateDatabase(conn, { migrationsFolder: brokenMigrationsDir })).toThrow(
        MigrationError,
      );

      const partialTable = conn.sqlite
        .query<{ name: string }, []>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'temp_partial'",
        )
        .get();
      expect(partialTable).toBeNull();
    } finally {
      conn.close();
    }
  });

  test("readiness probe check fails closed after the database connection is closed", () => {
    const dataDir = createTempDir();
    const conn = openDatabase({ dataDir });
    migrateDatabase(conn);
    expect(checkDatabaseReadiness(conn)).toEqual({ ok: true });

    conn.close();
    expect(checkDatabaseReadiness(conn).ok).toBe(false);
  });

  test("applies auth schema tables with unique (provider_id, account_id) and auth lock columns", () => {
    const dataDir = createTempDir();
    const conn = openDatabase({ dataDir });

    try {
      const result = migrateDatabase(conn);
      expect(result.schemaVersion).toBe(SUPPORTED_SCHEMA_VERSION);
      expect(SUPPORTED_SCHEMA_VERSION).toBeGreaterThanOrEqual(2);

      const now = new Date();
      conn.db
        .insert(user)
        .values({
          id: "usr-1",
          name: "Alice",
          email: "alice@example.com",
          emailVerified: false,
          role: "user",
          disabledAt: null,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      conn.db
        .insert(account)
        .values({
          id: "acc-1",
          accountId: JSON.stringify(["https://idp.example.com", "sub-1"]),
          providerId: "oidc",
          userId: "usr-1",
          createdAt: now,
          updatedAt: now,
        })
        .run();

      // Duplicate (providerId, accountId) must fail at SQLite constraint level
      expect(() =>
        conn.db
          .insert(account)
          .values({
            id: "acc-2",
            accountId: JSON.stringify(["https://idp.example.com", "sub-1"]),
            providerId: "oidc",
            userId: "usr-1",
            createdAt: now,
            updatedAt: now,
          })
          .run(),
      ).toThrow();

      conn.db
        .insert(session)
        .values({
          id: "sess-1",
          token: "tok-1",
          userId: "usr-1",
          expiresAt: new Date(now.getTime() + 60_000),
          createdAt: now,
          updatedAt: now,
        })
        .run();

      conn.db
        .insert(verification)
        .values({
          id: "ver-1",
          identifier: "reset-password:abc",
          value: "usr-1",
          expiresAt: new Date(now.getTime() + 60_000),
          createdAt: now,
          updatedAt: now,
        })
        .run();

      conn.db
        .insert(invitation)
        .values({
          id: "inv-1",
          email: "bob@example.com",
          tokenHash: "hash-1",
          createdByUserId: "usr-1",
          expiresAt: new Date(now.getTime() + 60_000),
          createdAt: now,
        })
        .run();

      const meta = conn.db.select().from(instanceMetadata).all()[0];
      expect(meta?.authMode).toBeNull();
      expect(meta?.oidcIssuer).toBeNull();
      expect(meta?.oidcClientId).toBeNull();
    } finally {
      conn.close();
    }
  });

  test("runOfflineMigration applies forward migrations against OPENSTUDY_DATA_DIR and fails closed on invalid or missing directory", () => {
    const dataDir = createTempDir();
    const result = runOfflineMigration({ OPENSTUDY_DATA_DIR: dataDir });
    expect(result.appliedCount).toBeGreaterThan(0);

    const missingDir = join(createTempDir(), "does-not-exist");
    expect(() => runOfflineMigration({ OPENSTUDY_DATA_DIR: missingDir })).toThrow();
    expect(() => runOfflineMigration({ OPENSTUDY_DATA_DIR: "" })).toThrow();

    const customMigrations = createMigrationsCopyWithExtra(
      "extra",
      "CREATE TABLE extra_check (id integer PRIMARY KEY);",
    );

    const conn = openDatabase({ dataDir });
    try {
      expect(() => verifySchemaCompatibility(conn, { migrationsFolder: customMigrations })).toThrow(
        SchemaCompatibilityError,
      );
    } finally {
      conn.close();
    }
  });
});
