import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkDatabaseReadiness,
  DEFAULT_MIGRATIONS_FOLDER,
  instanceMetadata,
  MigrationError,
  migrateDatabase,
  openDatabase,
  runOfflineMigration,
  SchemaCompatibilityError,
  SUPPORTED_SCHEMA_VERSION,
  verifySchemaCompatibility,
} from "./index";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-db-mig-test-"));
  tempDirs.push(dir);
  return dir;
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
    const brokenMigrationsDir = join(createTempDir(), "drizzle");
    cpSync(DEFAULT_MIGRATIONS_FOLDER, brokenMigrationsDir, { recursive: true });

    const journalPath = join(brokenMigrationsDir, "meta", "_journal.json");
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
    journal.entries.push({
      idx: (lastEntry?.idx ?? 0) + 1,
      version: "6",
      when: (lastEntry?.when ?? Date.now()) + 1000,
      tag: "0001_broken_migration",
      breakpoints: true,
    });
    writeFileSync(journalPath, JSON.stringify(journal, null, 2));
    writeFileSync(
      join(brokenMigrationsDir, "0001_broken_migration.sql"),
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

  test("runOfflineMigration applies forward migrations against OPENSTUDY_DATA_DIR and fails closed on missing directory", () => {
    const dataDir = createTempDir();
    const result = runOfflineMigration({ OPENSTUDY_DATA_DIR: dataDir });
    expect(result.appliedCount).toBeGreaterThan(0);

    const missingDir = join(createTempDir(), "does-not-exist");
    expect(() => runOfflineMigration({ OPENSTUDY_DATA_DIR: missingDir })).toThrow();

    // Ensure pending migrations fail when a new migration is added and AUTO_MIGRATE=false checks compatibility
    const customMigrations = join(createTempDir(), "custom-migrations");
    mkdirSync(join(customMigrations, "meta"), { recursive: true });
    cpSync(DEFAULT_MIGRATIONS_FOLDER, customMigrations, { recursive: true });
    const journalPath = join(customMigrations, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: Array<{
        idx: number;
        version: string;
        when: number;
        tag: string;
        breakpoints: boolean;
      }>;
    };
    const last = journal.entries.at(-1);
    journal.entries.push({
      idx: (last?.idx ?? 0) + 1,
      version: "6",
      when: (last?.when ?? Date.now()) + 1000,
      tag: "0001_extra",
      breakpoints: true,
    });
    writeFileSync(journalPath, JSON.stringify(journal, null, 2));
    writeFileSync(
      join(customMigrations, "0001_extra.sql"),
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
