import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OpenStudyDatabase } from "@openstudy/db";
import { type CollectionContext, openCollectionContext } from "./collection-context";
import type { InstanceRuntime } from "./runtime";
import type { SessionUserHandle } from "./runtime-registry";

/**
 * Handles bound to `userId` under a placeholder browser session, for tests that mint no Media
 * Asset capability. Use the public API harness's `actAs` when the session must exist.
 */
export function asUser(runtime: InstanceRuntime, userId: string): SessionUserHandle {
  return runtime.actAs({ userId, sessionId: "test-session" });
}

export function createTempDirTracker(prefix: string) {
  const dirs: string[] = [];

  return {
    create(): string {
      const dir = mkdtempSync(join(tmpdir(), prefix));
      dirs.push(dir);
      return dir;
    },
    cleanup(): void {
      for (const dir of dirs.splice(0)) {
        try {
          chmodSync(dir, 0o700);
        } catch {
          // Ignore cleanup chmod failures.
        }
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

export function writeSecretFile(dir: string, name: string, value: string, mode = 0o400): string {
  const filePath = join(dir, name);
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // Ignore if file does not exist yet.
  }
  writeFileSync(filePath, value, { mode: 0o600 });
  chmodSync(filePath, mode);
  return filePath;
}

export function createValidLocalEnv(
  baseDir: string,
  overrides?: Record<string, string>,
): Record<string, string> {
  const dataDir = join(baseDir, "data");
  const secretsDir = join(baseDir, "secrets");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(secretsDir, { recursive: true });

  return {
    OPENSTUDY_ORIGIN: "https://study.example.com/",
    OPENSTUDY_DATA_DIR: dataDir,
    OPENSTUDY_AUTH_MODE: "local",
    OPENSTUDY_BETTER_AUTH_SECRET_FILE: writeSecretFile(
      secretsDir,
      "better_auth_secret",
      "ba-super-secret-value-at-least-32-chars-long-001\n",
    ),
    OPENSTUDY_APP_SIGNING_KEY_FILE: writeSecretFile(
      secretsDir,
      "app_signing_key",
      "app-signing-key-distinct-at-least-32-chars-002\n",
    ),
    ...overrides,
  };
}

/**
 * Opens `userId`'s Collection context for a service test, throwing when the User is refused.
 * `ctx.now` is fixed when it opens: open one per call in tests where time moves.
 */
export function collectionOf(
  database: OpenStudyDatabase,
  userId: string,
  now?: number,
): CollectionContext {
  const opened = openCollectionContext(database, userId, now === undefined ? undefined : { now });
  if (!opened.ok) throw new Error(`${userId}: ${opened.message}`);
  return opened.context;
}
