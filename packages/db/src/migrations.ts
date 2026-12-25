import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_TIMEZONE,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  isValidIanaTimezone,
} from "@openstudy/domain";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { type MigrationMeta, readMigrationFiles } from "drizzle-orm/migrator";
import type { OpenStudyDatabase } from "./client";
import { executeCollectionCommand } from "./commands";
import { collections, SUPPORTED_SCHEMA_VERSION } from "./schema";

export const DEFAULT_MIGRATIONS_FOLDER = fileURLToPath(new URL("../drizzle", import.meta.url));

export type SchemaCompatibilityErrorCode =
  | "MIGRATIONS_FOLDER_MISSING"
  | "SCHEMA_UNINITIALIZED"
  | "PENDING_MIGRATIONS"
  | "SCHEMA_NEWER_THAN_SUPPORTED"
  | "SCHEMA_NEWER_OR_INCOMPATIBLE";

export class SchemaCompatibilityError extends Error {
  readonly code: SchemaCompatibilityErrorCode;

  constructor(code: SchemaCompatibilityErrorCode, message: string) {
    super(message);
    this.name = "SchemaCompatibilityError";
    this.code = code;
  }
}

export class MigrationError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "MigrationError";
  }
}

export interface MigrationManifest {
  readonly migrationsFolder: string;
  readonly entries: readonly MigrationMeta[];
  readonly hashes: ReadonlySet<string>;
  readonly latestFolderMillis: number;
}

export interface MigrationOptions {
  readonly migrationsFolder?: string;
  readonly manifest?: MigrationManifest;
  /** The server's `TZ`, used once: see `moveUtcCollectionsToServerTimezone`. */
  readonly serverTimezone?: string;
}

export interface MigrationResult {
  readonly appliedCount: number;
  readonly totalMigrations: number;
  readonly schemaVersion: number;
}

export type DatabaseReadinessResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: SchemaCompatibilityErrorCode | "DATABASE_CLOSED" | "DATABASE_UNAVAILABLE";
    };

let cachedDefaultManifest: MigrationManifest | null = null;

function hasJournal(folder: string): boolean {
  return existsSync(join(folder, "meta", "_journal.json"));
}

export function resolveMigrationsFolder(override?: string): string {
  const candidates: string[] = [];
  if (override?.trim()) {
    candidates.push(resolve(override.trim()));
  } else {
    candidates.push(
      DEFAULT_MIGRATIONS_FOLDER,
      resolve(process.cwd(), "packages/db/drizzle"),
      resolve(process.cwd(), "../../packages/db/drizzle"),
    );
  }

  for (const candidate of candidates) {
    if (hasJournal(candidate)) {
      return candidate;
    }
  }

  throw new SchemaCompatibilityError(
    "MIGRATIONS_FOLDER_MISSING",
    `Drizzle migrations journal (meta/_journal.json) could not be found (checked: ${candidates.join(", ")}).`,
  );
}

export function loadMigrationManifest(migrationsFolder?: string): MigrationManifest {
  const resolvedFolder = resolveMigrationsFolder(migrationsFolder);
  if (!migrationsFolder && resolvedFolder === DEFAULT_MIGRATIONS_FOLDER && cachedDefaultManifest) {
    return cachedDefaultManifest;
  }

  const entries = readMigrationFiles({ migrationsFolder: resolvedFolder });
  const hashes = new Set(entries.map((entry) => entry.hash));
  const latestFolderMillis = entries.reduce((max, entry) => Math.max(entry.folderMillis, max), 0);

  const manifest: MigrationManifest = {
    migrationsFolder: resolvedFolder,
    entries,
    hashes,
    latestFolderMillis,
  };

  if (!migrationsFolder && resolvedFolder === DEFAULT_MIGRATIONS_FOLDER) {
    cachedDefaultManifest = manifest;
  }

  return manifest;
}

function tableExists(sqlite: Database, tableName: string): boolean {
  const row = sqlite
    .query<{ name: string }, [string]>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    )
    .get(tableName);
  return row !== null;
}

interface AppliedMigrationRow {
  readonly hash: string;
  readonly created_at: number | string;
}

function readAppliedMigrations(sqlite: Database): AppliedMigrationRow[] {
  return sqlite
    .query<AppliedMigrationRow, []>(
      "SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at ASC",
    )
    .all();
}

function readUserVersion(sqlite: Database): number {
  const row = sqlite.query<{ user_version: number }, []>("PRAGMA user_version").get();
  return Number(row?.user_version ?? 0);
}

function readInstanceSchemaVersion(sqlite: Database): number | null {
  if (!tableExists(sqlite, "instance_metadata")) {
    return null;
  }
  const row = sqlite
    .query<{ schema_version: number }, []>(
      "SELECT schema_version FROM instance_metadata WHERE id = 1",
    )
    .get();
  return row ? Number(row.schema_version) : null;
}

function assertNotNewerSchema(sqlite: Database, manifest: MigrationManifest): void {
  const userVersion = readUserVersion(sqlite);
  if (userVersion > SUPPORTED_SCHEMA_VERSION) {
    throw new SchemaCompatibilityError(
      "SCHEMA_NEWER_THAN_SUPPORTED",
      `Database PRAGMA user_version (${userVersion}) is newer than this OpenStudy build supports (${SUPPORTED_SCHEMA_VERSION}). Refusing to start; restore a pre-upgrade backup or run a newer OpenStudy image.`,
    );
  }

  const storedSchemaVersion = readInstanceSchemaVersion(sqlite);
  if (storedSchemaVersion !== null && storedSchemaVersion > SUPPORTED_SCHEMA_VERSION) {
    throw new SchemaCompatibilityError(
      "SCHEMA_NEWER_THAN_SUPPORTED",
      `Database schema_version (${storedSchemaVersion}) is newer than this OpenStudy build supports (${SUPPORTED_SCHEMA_VERSION}). Refusing to start; restore a pre-upgrade backup or run a newer OpenStudy image.`,
    );
  }

  if (!tableExists(sqlite, "__drizzle_migrations")) {
    return;
  }

  const appliedRows = readAppliedMigrations(sqlite);
  for (const row of appliedRows) {
    const createdAt = Number(row.created_at);
    if (!manifest.hashes.has(row.hash) || createdAt > manifest.latestFolderMillis) {
      throw new SchemaCompatibilityError(
        "SCHEMA_NEWER_OR_INCOMPATIBLE",
        "Database contains migration history newer than or incompatible with this OpenStudy build. Refusing to start; do not run an older OpenStudy release against a migrated volume.",
      );
    }
  }
}

export function verifySchemaCompatibility(
  connection: OpenStudyDatabase,
  options?: MigrationOptions,
): void {
  const manifest = options?.manifest ?? loadMigrationManifest(options?.migrationsFolder);
  assertNotNewerSchema(connection.sqlite, manifest);

  if (!tableExists(connection.sqlite, "__drizzle_migrations")) {
    throw new SchemaCompatibilityError(
      "SCHEMA_UNINITIALIZED",
      "Database schema has not been initialized. Start with AUTO_MIGRATE=true or run offline `bun run db:migrate` first.",
    );
  }

  const appliedRows = readAppliedMigrations(connection.sqlite);
  const appliedHashes = new Set(appliedRows.map((row) => row.hash));

  const missingCount = manifest.entries.filter((entry) => !appliedHashes.has(entry.hash)).length;
  if (missingCount > 0) {
    throw new SchemaCompatibilityError(
      "PENDING_MIGRATIONS",
      `Database is missing ${missingCount} required migration(s). Start with AUTO_MIGRATE=true or run offline \`bun run db:migrate\` first.`,
    );
  }

  const storedSchemaVersion = readInstanceSchemaVersion(connection.sqlite);
  if (storedSchemaVersion === null || storedSchemaVersion < SUPPORTED_SCHEMA_VERSION) {
    throw new SchemaCompatibilityError(
      "PENDING_MIGRATIONS",
      "Database instance metadata is not yet initialized for this schema version. Run migrations before starting.",
    );
  }
}

function syncInstanceSchemaMetadata(sqlite: Database): void {
  const now = Date.now();
  const currentVersion = readInstanceSchemaVersion(sqlite);
  if (currentVersion === null) {
    sqlite
      .query(
        "INSERT INTO instance_metadata (id, schema_version, created_at, updated_at) VALUES (1, ?, ?, ?)",
      )
      .run(SUPPORTED_SCHEMA_VERSION, now, now);
  } else if (currentVersion < SUPPORTED_SCHEMA_VERSION) {
    sqlite
      .query("UPDATE instance_metadata SET schema_version = ?, updated_at = ? WHERE id = 1")
      .run(SUPPORTED_SCHEMA_VERSION, now);
  }

  const currentUserVersion = readUserVersion(sqlite);
  if (currentUserVersion < SUPPORTED_SCHEMA_VERSION) {
    sqlite.exec(`PRAGMA user_version = ${SUPPORTED_SCHEMA_VERSION};`);
  }
}

/** The first schema version whose Users choose a time zone at sign-up. */
const TIMEZONE_CHOICE_SCHEMA_VERSION = 23;
const UTC_ALIAS = /^(Etc\/)?(UTC|UCT|GMT([+-]?0)?|Greenwich|Universal|Zulu)$/i;

/**
 * Collections created before Users chose a time zone are on UTC by default, so the upgrade moves
 * them to the server's time zone, if that is set, valid and not UTC. Each move is a command, so
 * browsers and offline replicas pull it like any other change.
 */
function moveUtcCollectionsToServerTimezone(
  connection: OpenStudyDatabase,
  serverTimezone: string | undefined,
): void {
  const timezone = serverTimezone?.trim();
  if (!timezone || !isValidIanaTimezone(timezone) || UTC_ALIAS.test(timezone)) return;
  const onUtc = connection.db
    .select({ id: collections.id })
    .from(collections)
    .where(eq(collections.timezone, DEFAULT_TIMEZONE))
    .all();
  for (const { id } of onUtc) {
    const moved = executeCollectionCommand(
      connection,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: `server-timezone-move:${randomUUID()}`,
        collectionId: id,
        command: { type: "collection.update_preferences", payload: { timezone } },
      },
      { serverTimezoneMove: true },
    );
    if (!moved.ok) {
      throw new MigrationError(`Could not move Collection ${id} to ${timezone}: ${moved.message}`);
    }
  }
}

export function migrateDatabase(
  connection: OpenStudyDatabase,
  options?: MigrationOptions,
): MigrationResult {
  const manifest = options?.manifest ?? loadMigrationManifest(options?.migrationsFolder);
  assertNotNewerSchema(connection.sqlite, manifest);

  const beforeCount = tableExists(connection.sqlite, "__drizzle_migrations")
    ? readAppliedMigrations(connection.sqlite).length
    : 0;

  try {
    migrate(connection.db, { migrationsFolder: manifest.migrationsFolder });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new MigrationError(`Forward Drizzle migration failed: ${detail}`, { cause: error });
  }

  // The stored schema version decides whether to move, and both commit together: a crash before
  // this point retries the move at the next start, and one after it never repeats it.
  connection.sqlite
    .transaction(() => {
      const upgradedFrom = readInstanceSchemaVersion(connection.sqlite);
      if (upgradedFrom !== null && upgradedFrom < TIMEZONE_CHOICE_SCHEMA_VERSION) {
        moveUtcCollectionsToServerTimezone(connection, options?.serverTimezone);
      }
      syncInstanceSchemaMetadata(connection.sqlite);
    })
    .immediate();
  verifySchemaCompatibility(connection, { manifest });

  const afterCount = readAppliedMigrations(connection.sqlite).length;

  return {
    appliedCount: Math.max(0, afterCount - beforeCount),
    totalMigrations: manifest.entries.length,
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
  };
}

export function checkDatabaseReadiness(
  connection: OpenStudyDatabase,
  options?: MigrationOptions,
): DatabaseReadinessResult {
  if (connection.isClosed()) {
    return { ok: false, code: "DATABASE_CLOSED" };
  }

  try {
    const ping = connection.sqlite.query<{ ok: number }, []>("SELECT 1 AS ok").get();
    if (ping?.ok !== 1) {
      return { ok: false, code: "DATABASE_UNAVAILABLE" };
    }
    verifySchemaCompatibility(connection, options);
    return { ok: true };
  } catch (error) {
    if (error instanceof SchemaCompatibilityError) {
      return { ok: false, code: error.code };
    }
    return { ok: false, code: "DATABASE_UNAVAILABLE" };
  }
}
