import { randomUUID } from "node:crypto";
import { closeSync, constants, mkdirSync, openSync, statSync, unlinkSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

export const DEFAULT_DATA_DIR = "/data";
export const DEFAULT_DATABASE_FILENAME = "openstudy.db";
export const DEFAULT_MEDIA_DIRNAME = "media";

export interface LocalDataPaths {
  readonly dataDir: string;
  readonly databasePath: string;
  readonly mediaDir: string;
}

export type LocalStorageErrorCode =
  | "DATA_DIR_INVALID"
  | "DATA_DIR_MISSING"
  | "DATA_DIR_NOT_DIRECTORY"
  | "DATA_DIR_NOT_WRITABLE"
  | "MEDIA_DIR_NOT_DIRECTORY"
  | "MEDIA_DIR_NOT_WRITABLE";

export class LocalStorageError extends Error {
  readonly code: LocalStorageErrorCode;

  constructor(code: LocalStorageErrorCode, message: string) {
    super(message);
    this.name = "LocalStorageError";
    this.code = code;
  }
}

export function resolveDatabasePath(
  dataDir: string,
  filename: string = DEFAULT_DATABASE_FILENAME,
): string {
  return join(dataDir, filename);
}

export function resolveDataPaths(
  dataDir: string,
  filename: string = DEFAULT_DATABASE_FILENAME,
): LocalDataPaths {
  const normalizedDataDir = resolve(dataDir);
  return {
    dataDir: normalizedDataDir,
    databasePath: join(normalizedDataDir, filename),
    mediaDir: join(normalizedDataDir, DEFAULT_MEDIA_DIRNAME),
  };
}

function assertWritableDirectory(
  dirPath: string,
  errorCode: "DATA_DIR_NOT_WRITABLE" | "MEDIA_DIR_NOT_WRITABLE",
  label: string,
): void {
  const stat = statSync(dirPath);
  if ((stat.mode & 0o222) === 0) {
    throw new LocalStorageError(
      errorCode,
      `${label} "${dirPath}" is read-only; ensure the mounted volume is writable by the OpenStudy runtime UID/GID.`,
    );
  }

  const probePath = join(dirPath, `.openstudy-write-probe-${process.pid}-${randomUUID()}`);
  let fd: number | undefined;
  try {
    fd = openSync(probePath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "UNKNOWN";
    throw new LocalStorageError(
      errorCode,
      `${label} "${dirPath}" is not writable by the OpenStudy runtime process (${code}). Pre-create and chown the bind mount or volume before startup.`,
    );
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close failure on cleanup.
      }
      try {
        unlinkSync(probePath);
      } catch {
        // Ignore unlink failure on cleanup.
      }
    }
  }
}

export function verifyLocalDataDirectory(
  dataDir: string,
  filename: string = DEFAULT_DATABASE_FILENAME,
): LocalDataPaths {
  const trimmed = dataDir.trim();
  if (!trimmed || !isAbsolute(trimmed)) {
    throw new LocalStorageError(
      "DATA_DIR_INVALID",
      `Local data directory must be a non-empty absolute path (received "${dataDir}").`,
    );
  }

  const paths = resolveDataPaths(trimmed, filename);

  let dataStat: ReturnType<typeof statSync>;
  try {
    dataStat = statSync(paths.dataDir);
  } catch {
    throw new LocalStorageError(
      "DATA_DIR_MISSING",
      `Local data directory "${paths.dataDir}" does not exist. Mount or create the persistent volume before starting OpenStudy.`,
    );
  }

  if (!dataStat.isDirectory()) {
    throw new LocalStorageError(
      "DATA_DIR_NOT_DIRECTORY",
      `Local data path "${paths.dataDir}" is not a directory.`,
    );
  }

  assertWritableDirectory(paths.dataDir, "DATA_DIR_NOT_WRITABLE", "Local data directory");

  let mediaExists = false;
  try {
    const mediaStat = statSync(paths.mediaDir);
    mediaExists = true;
    if (!mediaStat.isDirectory()) {
      throw new LocalStorageError(
        "MEDIA_DIR_NOT_DIRECTORY",
        `Private media path "${paths.mediaDir}" exists but is not a directory.`,
      );
    }
  } catch (error) {
    if (error instanceof LocalStorageError) {
      throw error;
    }
  }

  if (!mediaExists) {
    try {
      mkdirSync(paths.mediaDir, { mode: 0o750 });
    } catch (error) {
      const code = error instanceof Error && "code" in error ? String(error.code) : "UNKNOWN";
      throw new LocalStorageError(
        "MEDIA_DIR_NOT_WRITABLE",
        `Could not create private media directory "${paths.mediaDir}" (${code}).`,
      );
    }
  }

  assertWritableDirectory(paths.mediaDir, "MEDIA_DIR_NOT_WRITABLE", "Private media directory");

  return paths;
}
