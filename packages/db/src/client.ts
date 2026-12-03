import { Database } from "bun:sqlite";
import { type BunSQLiteDatabase, drizzle } from "drizzle-orm/bun-sqlite";
import { type OpenStudySchema, schema } from "./schema";
import {
  DEFAULT_DATABASE_FILENAME,
  type LocalDataPaths,
  verifyLocalDataDirectory,
} from "./storage";

export interface OpenDatabaseOptions {
  readonly dataDir: string;
  readonly filename?: string;
  readonly busyTimeoutMs?: number;
}

export interface OpenStudyDatabase {
  readonly sqlite: Database;
  readonly db: BunSQLiteDatabase<OpenStudySchema>;
  readonly paths: LocalDataPaths;
  isClosed(): boolean;
  close(): void;
}

const DEFAULT_BUSY_TIMEOUT_MS = 5_000;

export function openDatabase(options: OpenDatabaseOptions): OpenStudyDatabase {
  const paths = verifyLocalDataDirectory(
    options.dataDir,
    options.filename ?? DEFAULT_DATABASE_FILENAME,
  );
  const busyTimeoutMs = options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS;

  const sqlite = new Database(paths.databasePath, { create: true, readwrite: true });

  try {
    sqlite.exec("PRAGMA journal_mode = WAL;");
    sqlite.exec("PRAGMA synchronous = NORMAL;");
    sqlite.exec("PRAGMA foreign_keys = ON;");
    sqlite.exec(`PRAGMA busy_timeout = ${Math.trunc(busyTimeoutMs)};`);
  } catch (error) {
    sqlite.close();
    throw error;
  }

  const db = drizzle({ client: sqlite, schema });
  let closed = false;

  return {
    sqlite,
    db,
    paths,
    isClosed() {
      return closed;
    },
    close() {
      if (closed) {
        return;
      }
      closed = true;
      sqlite.close();
    },
  };
}
