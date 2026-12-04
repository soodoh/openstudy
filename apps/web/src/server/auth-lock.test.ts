import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { openDatabase, user } from "@openstudy/db";
import { InstanceAuthLockError } from "./auth-lock";
import { createInstanceRuntime, type InstanceRuntime } from "./runtime";
import { createTempDirTracker, createValidLocalEnv, writeSecretFile } from "./test-helpers";

const tempDirs = createTempDirTracker("openstudy-auth-lock-test-");
const runtimes: InstanceRuntime[] = [];

afterEach(() => {
  for (const runtime of runtimes.splice(0)) {
    runtime.close();
  }
  tempDirs.cleanup();
});

function createValidOidcEnv(
  dir: string,
  overrides?: {
    issuer?: string;
    clientId?: string;
    clientSecret?: string;
  },
): Record<string, string> {
  const secretsDir = join(dir, "secrets");
  const base = createValidLocalEnv(dir);
  return {
    ...base,
    OPENSTUDY_AUTH_MODE: "oidc",
    OPENSTUDY_OIDC_ISSUER: overrides?.issuer ?? "https://idp.example.com/realms/openstudy",
    OPENSTUDY_OIDC_CLIENT_ID: overrides?.clientId ?? "openstudy-web",
    OPENSTUDY_OIDC_CLIENT_SECRET_FILE: writeSecretFile(
      secretsDir,
      "oidc_client_secret",
      overrides?.clientSecret ?? "oidc-client-secret-v1",
    ),
  };
}

function seedUser(dataDir: string, id: string, email: string): void {
  const conn = openDatabase({ dataDir });
  try {
    const now = new Date();
    conn.db
      .insert(user)
      .values({
        id,
        name: "Test User",
        email,
        emailVerified: false,
        role: "user",
        disabledAt: null,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  } finally {
    conn.close();
  }
}

describe("populated-Instance auth lock", () => {
  test("allows switching auth mode before any User exists on an empty Instance", () => {
    const dir = tempDirs.create();

    const localRuntime = createInstanceRuntime();
    runtimes.push(localRuntime);
    localRuntime.bootstrap(createValidLocalEnv(dir));
    localRuntime.close();

    const oidcRuntime = createInstanceRuntime();
    runtimes.push(oidcRuntime);
    oidcRuntime.bootstrap(createValidOidcEnv(dir));
    expect(oidcRuntime.checkReadiness()).toEqual({ ready: true });
  });

  test("fails closed on a populated local Instance when switched to OIDC mode", () => {
    const dir = tempDirs.create();
    const localEnv = createValidLocalEnv(dir);

    const localRuntime = createInstanceRuntime();
    runtimes.push(localRuntime);
    localRuntime.bootstrap(localEnv);
    localRuntime.close();

    seedUser(join(dir, "data"), "usr-local-1", "alice@example.com");

    const oidcRuntime = createInstanceRuntime();
    runtimes.push(oidcRuntime);
    expect(() => oidcRuntime.bootstrap(createValidOidcEnv(dir))).toThrow(InstanceAuthLockError);
    expect(oidcRuntime.checkReadiness()).toEqual({ ready: false });
  });

  test("fails closed on a populated OIDC Instance if mode, issuer, or client ID changes, while allowing client-secret rotation", () => {
    const dir = tempDirs.create();
    const initialOidcEnv = createValidOidcEnv(dir, {
      issuer: "https://idp.example.com/realms/openstudy",
      clientId: "openstudy-web",
      clientSecret: "oidc-secret-version-1",
    });

    const firstRuntime = createInstanceRuntime();
    runtimes.push(firstRuntime);
    firstRuntime.bootstrap(initialOidcEnv);
    firstRuntime.close();

    seedUser(join(dir, "data"), "usr-oidc-1", "alice@example.com");

    // Client-secret rotation MUST succeed
    const rotatedRuntime = createInstanceRuntime();
    runtimes.push(rotatedRuntime);
    rotatedRuntime.bootstrap(
      createValidOidcEnv(dir, {
        issuer: "https://idp.example.com/realms/openstudy",
        clientId: "openstudy-web",
        clientSecret: "oidc-secret-version-2-rotated",
      }),
    );
    expect(rotatedRuntime.checkReadiness()).toEqual({ ready: true });
    rotatedRuntime.close();

    // Switching to local mode MUST fail closed
    const localRuntime = createInstanceRuntime();
    runtimes.push(localRuntime);
    expect(() => localRuntime.bootstrap(createValidLocalEnv(dir))).toThrow(InstanceAuthLockError);
    expect(localRuntime.checkReadiness()).toEqual({ ready: false });

    // Changing OIDC issuer MUST fail closed
    const changedIssuerRuntime = createInstanceRuntime();
    runtimes.push(changedIssuerRuntime);
    expect(() =>
      changedIssuerRuntime.bootstrap(
        createValidOidcEnv(dir, {
          issuer: "https://other-idp.example.com/realms/openstudy",
          clientId: "openstudy-web",
          clientSecret: "oidc-secret-version-2-rotated",
        }),
      ),
    ).toThrow(InstanceAuthLockError);
    expect(changedIssuerRuntime.checkReadiness()).toEqual({ ready: false });

    // Changing OIDC client ID MUST fail closed
    const changedClientRuntime = createInstanceRuntime();
    runtimes.push(changedClientRuntime);
    expect(() =>
      changedClientRuntime.bootstrap(
        createValidOidcEnv(dir, {
          issuer: "https://idp.example.com/realms/openstudy",
          clientId: "openstudy-other-client",
          clientSecret: "oidc-secret-version-2-rotated",
        }),
      ),
    ).toThrow(InstanceAuthLockError);
    expect(changedClientRuntime.checkReadiness()).toEqual({ ready: false });
  });
});
