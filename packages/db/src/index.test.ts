import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_DATABASE_FILENAME,
  DEFAULT_MEDIA_DIRNAME,
  LocalStorageError,
  resolveDatabasePath,
  resolveDataPaths,
  verifyLocalDataDirectory,
} from "./index";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-db-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      chmodSync(dir, 0o700);
    } catch {
      // Ignore if already removed or inaccessible.
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("@openstudy/db local storage", () => {
  test("resolves database and private media paths inside the configured data directory", () => {
    expect(DEFAULT_DATABASE_FILENAME).toBe("openstudy.db");
    expect(DEFAULT_MEDIA_DIRNAME).toBe("media");
    expect(resolveDatabasePath("/data")).toBe("/data/openstudy.db");
    expect(resolveDatabasePath("/data/")).toBe("/data/openstudy.db");
    expect(resolveDataPaths("/data/")).toEqual({
      dataDir: "/data",
      databasePath: "/data/openstudy.db",
      mediaDir: "/data/media",
    });
  });

  test("verifies a writable local data directory and ensures the private media directory exists", () => {
    const dataDir = createTempDir();

    const paths = verifyLocalDataDirectory(dataDir);

    expect(paths).toEqual({
      dataDir,
      databasePath: join(dataDir, "openstudy.db"),
      mediaDir: join(dataDir, "media"),
    });
    expect(existsSync(paths.mediaDir)).toBe(true);
    expect(statSync(paths.mediaDir).isDirectory()).toBe(true);
  });

  test("fails closed when the local data directory is missing", () => {
    const parentDir = createTempDir();
    const missingDir = join(parentDir, "nonexistent");

    expect(() => verifyLocalDataDirectory(missingDir)).toThrow(LocalStorageError);
    expect(existsSync(missingDir)).toBe(false);
  });

  test("fails closed when the local data path is a regular file", () => {
    const parentDir = createTempDir();
    const filePath = join(parentDir, "not-a-dir");
    writeFileSync(filePath, "hello");

    expect(() => verifyLocalDataDirectory(filePath)).toThrow(LocalStorageError);
  });

  test("fails closed when the local data directory is not writable", () => {
    const dataDir = createTempDir();
    chmodSync(dataDir, 0o555);

    expect(() => verifyLocalDataDirectory(dataDir)).toThrow(LocalStorageError);
  });

  test("fails closed when the private media path is a regular file", () => {
    const dataDir = createTempDir();
    writeFileSync(join(dataDir, "media"), "not-a-dir");

    expect(() => verifyLocalDataDirectory(dataDir)).toThrow(LocalStorageError);
  });
});
