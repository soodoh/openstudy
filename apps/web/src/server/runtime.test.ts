import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  migrateDatabase,
  openDatabase,
  runOfflineMigration,
  SchemaCompatibilityError,
  SUPPORTED_SCHEMA_VERSION,
} from "@openstudy/db";
import { InstanceConfigError } from "./config";
import { handleLivenessProbe, handleReadinessProbe } from "./health";
import { createInstanceRuntime, type InstanceRuntime } from "./runtime";

const tempDirs: string[] = [];
const runtimes: InstanceRuntime[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-runtime-test-"));
  tempDirs.push(dir);
  return dir;
}

function writeSecretFile(dir: string, name: string, value: string, mode = 0o400): string {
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

function createValidEnv(
  baseDir: string,
  overrides?: Record<string, string>,
): Record<string, string> {
  const dataDir = join(baseDir, "data");
  const secretsDir = join(baseDir, "secrets");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(secretsDir, { recursive: true });

  return {
    OPENSTUDY_ORIGIN: "https://study.example.com",
    OPENSTUDY_DATA_DIR: dataDir,
    OPENSTUDY_AUTH_MODE: "local",
    OPENSTUDY_BETTER_AUTH_SECRET_FILE: writeSecretFile(
      secretsDir,
      "better_auth_secret",
      "runtime-better-auth-secret-canary-32-chars-0001",
    ),
    OPENSTUDY_APP_SIGNING_KEY_FILE: writeSecretFile(
      secretsDir,
      "app_signing_key",
      "runtime-app-signing-key-canary-32-chars-0002",
    ),
    ...overrides,
  };
}

afterEach(() => {
  for (const runtime of runtimes.splice(0)) {
    runtime.close();
  }
  for (const dir of tempDirs.splice(0)) {
    try {
      chmodSync(dir, 0o700);
    } catch {
      // Ignore cleanup chmod failures.
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("InstanceRuntime & health probes", () => {
  test("liveness reports 200 while readiness stays 503 before bootstrap completes", async () => {
    const runtime = createInstanceRuntime();
    runtimes.push(runtime);

    const liveRes = handleLivenessProbe();
    expect(liveRes.status).toBe(200);
    expect(liveRes.headers.get("cache-control")).toBe("no-store");
    expect(await liveRes.json()).toEqual({ status: "ok" });

    const readyRes = handleReadinessProbe(runtime);
    expect(readyRes.status).toBe(503);
    expect(readyRes.headers.get("cache-control")).toBe("no-store");
    expect(await readyRes.json()).toEqual({ status: "unavailable" });
  });

  test("bootstrapping against a fresh local data dir runs migrations before readiness turns 200", async () => {
    const dir = createTempDir();
    const env = createValidEnv(dir);
    const runtime = createInstanceRuntime();
    runtimes.push(runtime);

    expect(handleReadinessProbe(runtime).status).toBe(503);

    const result = runtime.bootstrap(env);
    expect(result.migrationsApplied).toBeGreaterThan(0);

    const readyRes = handleReadinessProbe(runtime);
    expect(readyRes.status).toBe(200);
    expect(readyRes.headers.get("cache-control")).toBe("no-store");
    const bodyText = await readyRes.text();
    expect(JSON.parse(bodyText)).toEqual({ status: "ok" });
    expect(bodyText).not.toContain("canary");
    expect(bodyText).not.toContain(dir);
    expect(bodyText).not.toContain("study.example.com");
  });

  test("AUTO_MIGRATE=false fails closed on a fresh DB until offline db:migrate runs", async () => {
    const dir = createTempDir();
    const env = createValidEnv(dir, { AUTO_MIGRATE: "false" });

    const failingRuntime = createInstanceRuntime();
    runtimes.push(failingRuntime);
    expect(() => failingRuntime.bootstrap(env)).toThrow(SchemaCompatibilityError);

    const unreadyRes = handleReadinessProbe(failingRuntime);
    expect(unreadyRes.status).toBe(503);
    expect(unreadyRes.headers.get("cache-control")).toBe("no-store");
    expect(await unreadyRes.json()).toEqual({ status: "unavailable" });

    // Offline maintenance migration succeeds
    runOfflineMigration({ OPENSTUDY_DATA_DIR: env.OPENSTUDY_DATA_DIR });

    // Subsequent startup with AUTO_MIGRATE=false now passes the schema gate
    const readyRuntime = createInstanceRuntime();
    runtimes.push(readyRuntime);
    const result = readyRuntime.bootstrap(env);
    expect(result.migrationsApplied).toBe(0);
    expect(handleReadinessProbe(readyRuntime).status).toBe(200);
  });

  test("fails closed when database schema version is newer than supported", async () => {
    const dir = createTempDir();
    const env = createValidEnv(dir);
    const dataDir = join(dir, "data");

    const db = openDatabase({ dataDir });
    migrateDatabase(db);
    db.sqlite
      .query("UPDATE instance_metadata SET schema_version = ? WHERE id = 1")
      .run(SUPPORTED_SCHEMA_VERSION + 2);
    db.close();

    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    expect(() => runtime.bootstrap(env)).toThrow(SchemaCompatibilityError);
    expect(handleReadinessProbe(runtime).status).toBe(503);
  });

  test("readiness succeeds without external IdP/SMTP reachability and degrades when DB closes", async () => {
    const dir = createTempDir();
    const secretsDir = join(dir, "secrets");
    mkdirSync(secretsDir, { recursive: true });
    const env = createValidEnv(dir, {
      OPENSTUDY_AUTH_MODE: "oidc",
      OPENSTUDY_OIDC_ISSUER: "https://unreachable.invalid/realms/openstudy",
      OPENSTUDY_OIDC_CLIENT_ID: "openstudy-client",
      OPENSTUDY_OIDC_CLIENT_SECRET_FILE: writeSecretFile(
        secretsDir,
        "oidc_secret",
        "oidc-client-secret-canary",
      ),
      OPENSTUDY_SMTP_HOST: "unreachable.invalid",
      OPENSTUDY_SMTP_FROM: "noreply@example.com",
      OPENSTUDY_SMTP_USERNAME: "mailer",
      OPENSTUDY_SMTP_PASSWORD_FILE: writeSecretFile(
        secretsDir,
        "smtp_secret",
        "smtp-password-canary",
      ),
    });

    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    runtime.bootstrap(env);

    const readyRes = handleReadinessProbe(runtime);
    expect(readyRes.status).toBe(200);

    // Closing DB makes readiness fail closed while liveness stays 200
    runtime.close();
    expect(handleLivenessProbe().status).toBe(200);
    expect(handleReadinessProbe(runtime).status).toBe(503);
  });

  test("fails closed on invalid config without leaking secret material", () => {
    const dir = createTempDir();
    const shortSecret = "too-short-runtime-secret-canary";
    const secretsDir = join(dir, "secrets");
    mkdirSync(secretsDir, { recursive: true });
    const env = createValidEnv(dir, {
      OPENSTUDY_ORIGIN: "http://insecure.example.com",
      OPENSTUDY_BETTER_AUTH_SECRET_FILE: writeSecretFile(secretsDir, "short_secret", shortSecret),
    });

    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    try {
      runtime.bootstrap(env);
      throw new Error("Expected bootstrap to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(InstanceConfigError);
      expect((error as Error).message).not.toContain(shortSecret);
    }
    expect(handleReadinessProbe(runtime).status).toBe(503);
  });

  test("start.ts entrypoint fails closed with non-zero exit and secret-free stderr on invalid startup config", async () => {
    const dir = createTempDir();
    const secretsDir = join(dir, "secrets");
    mkdirSync(secretsDir, { recursive: true });
    const canary = "subprocess-secret-canary-should-never-leak";
    const env = createValidEnv(dir, {
      OPENSTUDY_ORIGIN: "http://not-https.example.com",
      OPENSTUDY_BETTER_AUTH_SECRET: canary,
    });

    const startScriptPath = resolve(import.meta.dir, "../../scripts/start.ts");
    const proc = Bun.spawn(["bun", startScriptPath], {
      env: {
        PATH: process.env.PATH ?? "",
        ...env,
      },
      stdout: "pipe",
      stderr: "pipe",
    });

    const [exitCode, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);

    expect(exitCode).not.toBe(0);
    expect(stderr).toContain("OPENSTUDY_ORIGIN");
    expect(stderr).toContain("OPENSTUDY_BETTER_AUTH_SECRET_FILE");
    expect(stderr).not.toContain(canary);
    expect(stdout).not.toContain(canary);
  });
});
