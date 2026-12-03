import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const tempRoot = mkdtempSync(join(tmpdir(), "openstudy-e2e-"));
const dataDir = join(tempRoot, "data");
const secretsDir = join(tempRoot, "secrets");
mkdirSync(dataDir, { recursive: true });
mkdirSync(secretsDir, { recursive: true });

function writeReadOnlySecret(name: string): string {
  const filePath = join(secretsDir, name);
  writeFileSync(filePath, `${randomBytes(32).toString("hex")}\n`, { mode: 0o600 });
  chmodSync(filePath, 0o400);
  return filePath;
}

const betterAuthSecretFile = writeReadOnlySecret("better_auth_secret");
const appSigningKeyFile = writeReadOnlySecret("app_signing_key");

const startEntrypoint = resolve(import.meta.dir, "../../web/scripts/start.ts");

const child = Bun.spawn(["bun", startEntrypoint], {
  env: {
    ...process.env,
    HOST: process.env.HOST ?? "127.0.0.1",
    PORT: process.env.PORT ?? "4100",
    OPENSTUDY_ORIGIN: process.env.OPENSTUDY_ORIGIN ?? "https://e2e.openstudy.local",
    OPENSTUDY_DATA_DIR: dataDir,
    OPENSTUDY_AUTH_MODE: "local",
    OPENSTUDY_BETTER_AUTH_SECRET_FILE: betterAuthSecretFile,
    OPENSTUDY_APP_SIGNING_KEY_FILE: appSigningKeyFile,
    AUTO_MIGRATE: "true",
  },
  stdout: "inherit",
  stderr: "inherit",
});

let cleanedUp = false;
function cleanup(): void {
  if (cleanedUp) {
    return;
  }
  cleanedUp = true;
  try {
    chmodSync(betterAuthSecretFile, 0o600);
    chmodSync(appSigningKeyFile, 0o600);
  } catch {
    // Ignore cleanup chmod failures.
  }
  rmSync(tempRoot, { recursive: true, force: true });
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    child.kill(signal);
  });
}

const exitCode = await child.exited;
cleanup();
process.exit(exitCode);
