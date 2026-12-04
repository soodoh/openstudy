import { afterEach, describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { migrateDatabase, openDatabase } from "@openstudy/db";
import { runAdminCli } from "./admin-cli";
import { OIDC_PROVIDER_ID } from "./auth";
import { type OidcTestStub, startOidcTestStub } from "./oidc-test-stub";
import { createInstanceRuntime, type InstanceRuntime } from "./runtime";
import { createTempDirTracker, createValidLocalEnv, writeSecretFile } from "./test-helpers";

const tempDirs = createTempDirTracker("openstudy-admin-cli-test-");
const runtimes: InstanceRuntime[] = [];
const stubs: OidcTestStub[] = [];
const restoreFns: Array<() => void> = [];

afterEach(() => {
  for (const restore of restoreFns.splice(0)) {
    restore();
  }
  for (const runtime of runtimes.splice(0)) {
    runtime.close();
  }
  for (const stub of stubs.splice(0)) {
    stub.stop();
  }
  tempDirs.cleanup();
});

function captureIo(stdinValue = "") {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      readStdin: async () => stdinValue,
      promptHidden: async () => stdinValue,
      stdout: (line: string) => out.push(line),
      stderr: (line: string) => err.push(line),
    },
  };
}

describe("host-only admin CLI", () => {
  test("creates the initial local Instance Admin, rejects raw --password argv, rejects duplicate bootstrap, and authenticates cleanly", async () => {
    const dir = tempDirs.create();
    const env = createValidLocalEnv(dir);
    const dataDir = join(dir, "data");

    const conn = openDatabase({ dataDir });
    migrateDatabase(conn);
    conn.close();

    // Rejects raw --password on CLI argv
    const rawFlagCapture = captureIo();
    const rawFlagExit = await runAdminCli(
      ["create-local-admin", "--email", "admin@example.com", "--password", "insecure-argv-pass"],
      { OPENSTUDY_DATA_DIR: dataDir },
      rawFlagCapture.io,
    );
    expect(rawFlagExit).toBe(1);
    expect(rawFlagCapture.err.join("\n")).not.toContain("insecure-argv-pass");

    // Creates initial local Admin via --password-stdin
    const password = "initial-admin-password-001";
    const createCapture = captureIo(`${password}\n`);
    const createExit = await runAdminCli(
      [
        "create-local-admin",
        "--email",
        "Admin@Example.com",
        "--name",
        "Root Admin",
        "--password-stdin",
      ],
      { OPENSTUDY_DATA_DIR: dataDir },
      createCapture.io,
    );
    expect(createExit).toBe(0);
    const output = createCapture.out.join("\n");
    expect(output).toContain("admin@example.com");
    expect(output).not.toContain(password);

    // Second create-local-admin MUST fail closed because an active Admin already exists
    const dupCapture = captureIo("second-admin-password-002\n");
    const dupExit = await runAdminCli(
      ["create-local-admin", "--email", "admin2@example.com", "--password-stdin"],
      { OPENSTUDY_DATA_DIR: dataDir },
      dupCapture.io,
    );
    expect(dupExit).toBe(1);

    // Boot runtime in local mode and verify Admin can sign in immediately
    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    runtime.bootstrap(env);

    const signInRes = await runtime.handleAuthRequest(
      new Request("https://study.example.com/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://study.example.com",
        },
        body: JSON.stringify({
          email: "admin@example.com",
          password,
        }),
      }),
    );
    expect(signInRes.status).toBe(200);
    const cookie = signInRes.headers
      .getSetCookie()
      .map((c) => c.split(";")[0]?.trim())
      .join("; ");
    const session = await runtime.getActiveSession(new Headers({ cookie }));
    expect(session?.user.role).toBe("admin");
    expect(session?.user.email).toBe("admin@example.com");
  });

  test("promotes an exact immutable OIDC User ID and rejects local bootstrap in OIDC mode", async () => {
    const stub = await startOidcTestStub({
      initialUser: {
        sub: "sub-intended-admin",
        email: "ops@example.com",
        name: "Ops Lead",
        emailVerified: true,
      },
    });
    stubs.push(stub);
    restoreFns.push(stub.installScopedFetchTls());

    const dir = tempDirs.create();
    const base = createValidLocalEnv(dir);
    const secretsDir = join(dir, "secrets");
    const env = {
      ...base,
      OPENSTUDY_AUTH_MODE: "oidc",
      OPENSTUDY_OIDC_ISSUER: stub.issuer,
      OPENSTUDY_OIDC_CLIENT_ID: stub.clientId,
      OPENSTUDY_OIDC_CLIENT_SECRET_FILE: writeSecretFile(
        secretsDir,
        "oidc_client_secret",
        stub.clientSecret,
      ),
    };

    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    runtime.bootstrap(env);

    // Intended admin signs in via OIDC -> provisioned as ordinary non-admin User
    const initRes = await runtime.handleAuthRequest(
      new Request("https://study.example.com/api/auth/sign-in/social", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://study.example.com",
        },
        body: JSON.stringify({
          provider: OIDC_PROVIDER_ID,
          callbackURL: "/app",
          disableRedirect: true,
        }),
      }),
    );
    const initBody = (await initRes.json()) as { url: string };
    const authzRes = await fetch(initBody.url, { redirect: "manual" });
    const stateCookies = initRes.headers
      .getSetCookie()
      .map((c) => c.split(";")[0]?.trim())
      .join("; ");
    const cbRes = await runtime.handleAuthRequest(
      new Request(authzRes.headers.get("location") ?? "", {
        method: "GET",
        headers: { cookie: stateCookies },
      }),
    );
    const sessionCookies = [...initRes.headers.getSetCookie(), ...cbRes.headers.getSetCookie()]
      .map((c) => c.split(";")[0]?.trim())
      .join("; ");

    const beforePromote = await runtime.getActiveSession(new Headers({ cookie: sessionCookies }));
    expect(beforePromote?.user.role).toBe("user");
    const exactUserId = beforePromote?.user.id ?? "";

    // create-local-admin MUST fail closed in OIDC mode
    const dataDir = join(dir, "data");
    const wrongModeCapture = captureIo("some-local-password-123\n");
    const wrongModeExit = await runAdminCli(
      ["create-local-admin", "--email", "local@example.com", "--password-stdin"],
      { OPENSTUDY_DATA_DIR: dataDir },
      wrongModeCapture.io,
    );
    expect(wrongModeExit).toBe(1);

    // promote-oidc-admin rejects unknown User ID
    const missingIdCapture = captureIo();
    const missingIdExit = await runAdminCli(
      ["promote-oidc-admin", "--user-id", "non-existent-id"],
      { OPENSTUDY_DATA_DIR: dataDir },
      missingIdCapture.io,
    );
    expect(missingIdExit).toBe(1);

    // promote-oidc-admin promotes exact immutable User ID
    const promoteCapture = captureIo();
    const promoteExit = await runAdminCli(
      ["promote-oidc-admin", "--user-id", exactUserId],
      { OPENSTUDY_DATA_DIR: dataDir },
      promoteCapture.io,
    );
    expect(promoteExit).toBe(0);
    expect(promoteCapture.out.join("\n")).toContain(exactUserId);

    // Live session check immediately reflects promoted admin role
    const afterPromote = await runtime.getActiveSession(new Headers({ cookie: sessionCookies }));
    expect(afterPromote?.user.id).toBe(exactUserId);
    expect(afterPromote?.user.role).toBe("admin");
  });

  test("performs host-only admin recovery (re-enables, promotes, resets local password & revokes old sessions) and runs cleanly via scripts/admin.ts subprocess", async () => {
    const dir = tempDirs.create();
    const env = createValidLocalEnv(dir);
    const dataDir = join(dir, "data");

    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    runtime.bootstrap(env);

    // Create initial local admin via subprocess scripts/admin.ts
    const adminScript = resolve(import.meta.dir, "../../scripts/admin.ts");
    const initialPw = "initial-subprocess-pass-001";
    const createProc = Bun.spawnSync(
      [
        "bun",
        adminScript,
        "create-local-admin",
        "--email",
        "locked@example.com",
        "--name",
        "Locked Admin",
        "--password-stdin",
      ],
      {
        env: { PATH: process.env.PATH ?? "", OPENSTUDY_DATA_DIR: dataDir },
        stdin: Buffer.from(`${initialPw}\n`),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(createProc.exitCode).toBe(0);
    const stdoutText = new TextDecoder().decode(createProc.stdout);
    const idMatch = stdoutText.match(/user_id=([a-f0-9-]+)/i);
    expect(idMatch?.[1]).toBeDefined();
    const adminId = idMatch?.[1] ?? "";

    // Sign in to create an active session
    const signIn1 = await runtime.handleAuthRequest(
      new Request("https://study.example.com/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://study.example.com",
        },
        body: JSON.stringify({ email: "locked@example.com", password: initialPw }),
      }),
    );
    expect(signIn1.status).toBe(200);
    const oldCookie = signIn1.headers
      .getSetCookie()
      .map((c) => c.split(";")[0]?.trim())
      .join("; ");

    // Simulate lockout: demote and disable the admin
    const conn = openDatabase({ dataDir });
    try {
      conn.sqlite
        .query("UPDATE user SET role = 'user', disabled_at = ? WHERE id = ?")
        .run(Date.now(), adminId);
    } finally {
      conn.close();
    }

    // Recover admin via host-only recover-admin with --reset-password
    const recoveredPw = "recovered-admin-password-999";
    const recoverCapture = captureIo(`${recoveredPw}\n`);
    const recoverExit = await runAdminCli(
      ["recover-admin", "--user-id", adminId, "--reset-password", "--password-stdin"],
      { OPENSTUDY_DATA_DIR: dataDir },
      recoverCapture.io,
    );
    expect(recoverExit).toBe(0);
    expect(recoverCapture.out.join("\n")).not.toContain(recoveredPw);

    // Old session MUST have been revoked during password reset recovery
    expect(await runtime.getActiveSession(new Headers({ cookie: oldCookie }))).toBeNull();

    // Old password MUST fail; recovered password MUST succeed as active Admin
    const oldPwRes = await runtime.handleAuthRequest(
      new Request("https://study.example.com/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://study.example.com",
        },
        body: JSON.stringify({ email: "locked@example.com", password: initialPw }),
      }),
    );
    expect(oldPwRes.status).toBeGreaterThanOrEqual(400);

    const newPwRes = await runtime.handleAuthRequest(
      new Request("https://study.example.com/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://study.example.com",
        },
        body: JSON.stringify({ email: "locked@example.com", password: recoveredPw }),
      }),
    );
    expect(newPwRes.status).toBe(200);
    const newCookie = newPwRes.headers
      .getSetCookie()
      .map((c) => c.split(";")[0]?.trim())
      .join("; ");
    const active = await runtime.getActiveSession(new Headers({ cookie: newCookie }));
    expect(active?.user.id).toBe(adminId);
    expect(active?.user.role).toBe("admin");

    // list-users prints the immutable user ID
    const listCapture = captureIo();
    const listExit = await runAdminCli(
      ["list-users"],
      { OPENSTUDY_DATA_DIR: dataDir },
      listCapture.io,
    );
    expect(listExit).toBe(0);
    expect(listCapture.out.join("\n")).toContain(adminId);
    expect(listCapture.out.join("\n")).toContain("locked@example.com");
  });
});
