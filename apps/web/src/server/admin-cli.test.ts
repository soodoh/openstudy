import { afterEach, describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { migrateDatabase, openDatabase } from "@openstudy/db";
import { runAdminCli } from "./admin-cli";
import { OIDC_PROVIDER_ID } from "./auth";
import { type OidcTestStub, startOidcTestStub } from "./oidc-test-stub";
import { createInstanceRuntime, type InstanceRuntime } from "./runtime";
import { asUser, createTempDirTracker, createValidLocalEnv, writeSecretFile } from "./test-helpers";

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

describe("disable-user / enable-user", () => {
  const origin = "https://study.example.com";

  function signInRequest(runtime: InstanceRuntime, email: string, password: string) {
    return runtime.handleAuthRequest(
      new Request(`${origin}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({ email, password }),
      }),
    );
  }

  function listDecks(runtime: InstanceRuntime, secret: string) {
    return runtime.handlePublicApiRequest(
      new Request(`${origin}/api/v1/decks`, { headers: { authorization: `Bearer ${secret}` } }),
    );
  }

  async function startWithLearner() {
    const env = createValidLocalEnv(tempDirs.create());
    const cliEnv = { OPENSTUDY_DATA_DIR: env.OPENSTUDY_DATA_DIR ?? "" };
    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    runtime.bootstrap(env);
    const created = captureIo("admin-password-0001\n");
    expect(
      await runAdminCli(
        ["create-local-admin", "--email", "admin@example.com", "--password-stdin"],
        cliEnv,
        created.io,
      ),
    ).toBe(0);
    const adminId = /user_id=(\S+),/.exec(created.out.join("\n"))?.[1] ?? "";
    const invited = await asUser(runtime, adminId).admin.createInvitation({
      email: "learner@example.com",
    });
    if (!invited.ok) throw new Error(invited.error);
    const redeemed = await runtime.redeemInvitation({
      token: invited.token,
      name: "Learner",
      password: "learner-password-0001",
      headers: new Headers({ origin }),
    });
    expect(redeemed.status).toBe(201);
    const learnerCookie = redeemed.headers
      .getSetCookie()
      .map((cookie) => cookie.split(";")[0]?.trim())
      .join("; ");
    const { user: learner } = (await redeemed.json()) as { user: { id: string } };
    const pat = asUser(runtime, learner.id).account.createPersonalAccessToken({
      label: "Sync script",
      scopes: ["decks:read"],
    });
    if (!pat.ok) throw new Error(pat.error);
    expect((await listDecks(runtime, pat.secret)).status).toBe(200);
    return {
      runtime,
      cliEnv,
      adminId,
      learnerId: learner.id,
      learnerCookie,
      patSecret: pat.secret,
    };
  }

  test("are listed in the CLI usage", async () => {
    const capture = captureIo();
    await runAdminCli([], {}, capture.io);
    expect(capture.out.join("\n")).toMatch(/^ {2}disable-user +--user-id <exact-user-id>/m);
    expect(capture.out.join("\n")).toMatch(/^ {2}enable-user +--user-id <exact-user-id>/m);
  });

  test("disabling ends the User's sessions and stops their PATs; enabling lets them sign in again without reviving either", async () => {
    const { runtime, cliEnv, learnerId, learnerCookie, patSecret } = await startWithLearner();

    const disabled = captureIo();
    expect(await runAdminCli(["disable-user", "--user-id", learnerId], cliEnv, disabled.io)).toBe(
      0,
    );
    expect(disabled.out).toEqual([
      `[openstudy:admin] Disabled User and ended their sessions and personal access tokens (user_id=${learnerId}, email=learner@example.com).`,
    ]);
    expect(await runtime.getActiveSession(new Headers({ cookie: learnerCookie }))).toBeNull();
    expect((await listDecks(runtime, patSecret)).status).toBe(401);
    const refused = await signInRequest(runtime, "learner@example.com", "learner-password-0001");
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "USER_DISABLED" });

    const listed = captureIo();
    expect(await runAdminCli(["list-users"], cliEnv, listed.io)).toBe(0);
    expect(listed.out.join("\n")).toContain(
      `user_id=${learnerId} email=learner@example.com role=user status=disabled`,
    );

    const enabled = captureIo();
    expect(await runAdminCli(["enable-user", "--user-id", learnerId], cliEnv, enabled.io)).toBe(0);
    expect(enabled.out).toEqual([
      `[openstudy:admin] Enabled User; they can sign in again but need new personal access tokens (user_id=${learnerId}, email=learner@example.com).`,
    ]);
    expect(
      (await signInRequest(runtime, "learner@example.com", "learner-password-0001")).status,
    ).toBe(200);
    expect(await runtime.getActiveSession(new Headers({ cookie: learnerCookie }))).toBeNull();
    expect((await listDecks(runtime, patSecret)).status).toBe(401);
  });

  test("refuses to disable the last active Instance Admin or an unknown User", async () => {
    const { runtime, cliEnv, adminId } = await startWithLearner();

    const lastAdmin = captureIo();
    expect(await runAdminCli(["disable-user", "--user-id", adminId], cliEnv, lastAdmin.io)).toBe(1);
    expect(lastAdmin.err.join("\n")).toContain("Cannot disable the last active Instance Admin.");
    expect((await signInRequest(runtime, "admin@example.com", "admin-password-0001")).status).toBe(
      200,
    );

    for (const command of ["disable-user", "enable-user"]) {
      const unknown = captureIo();
      expect(await runAdminCli([command, "--user-id", "no-such-user"], cliEnv, unknown.io)).toBe(1);
      expect(unknown.err).toEqual([
        '[openstudy:admin] Error: No User found with exact ID "no-such-user".',
      ]);
      const missing = captureIo();
      expect(await runAdminCli([command], cliEnv, missing.io)).toBe(1);
      expect(missing.err.join("\n")).toContain(`${command} requires --user-id <exact-user-id>.`);
    }
  });
});

describe("demote-admin", () => {
  async function startWithTwoAdmins() {
    const env = createValidLocalEnv(tempDirs.create());
    const cliEnv = { OPENSTUDY_DATA_DIR: env.OPENSTUDY_DATA_DIR ?? "" };
    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    runtime.bootstrap(env);
    const created = captureIo("admin-password-0001\n");
    expect(
      await runAdminCli(
        ["create-local-admin", "--email", "admin@example.com", "--password-stdin"],
        cliEnv,
        created.io,
      ),
    ).toBe(0);
    const adminId = /user_id=(\S+),/.exec(created.out.join("\n"))?.[1] ?? "";
    const invited = await asUser(runtime, adminId).admin.createInvitation({
      email: "second@example.com",
    });
    if (!invited.ok) throw new Error(invited.error);
    const redeemed = await runtime.redeemInvitation({
      token: invited.token,
      name: "Second",
      password: "second-password-0001",
      headers: new Headers({ origin: "https://study.example.com" }),
    });
    expect(redeemed.status).toBe(201);
    const { user: second } = (await redeemed.json()) as { user: { id: string } };
    expect((await asUser(runtime, adminId).admin.setUserRole(second.id, "admin")).ok).toBe(true);
    return { runtime, cliEnv, adminId, secondId: second.id };
  }

  test("is listed in the CLI usage", async () => {
    const capture = captureIo();
    await runAdminCli([], {}, capture.io);
    expect(capture.out.join("\n")).toMatch(/^ {2}demote-admin +--user-id <exact-user-id>/m);
  });

  test("makes an Instance Admin a regular User who keeps their access", async () => {
    const { runtime, cliEnv, adminId, secondId } = await startWithTwoAdmins();

    const demoted = captureIo();
    expect(await runAdminCli(["demote-admin", "--user-id", secondId], cliEnv, demoted.io)).toBe(0);
    expect(demoted.out).toEqual([
      `[openstudy:admin] Demoted Instance Admin to User (user_id=${secondId}, email=second@example.com).`,
    ]);
    expect(await asUser(runtime, secondId).admin.listUsers()).toMatchObject({
      ok: false,
      status: 403,
    });

    const listed = captureIo();
    expect(await runAdminCli(["list-users"], cliEnv, listed.io)).toBe(0);
    expect(listed.out.join("\n")).toContain(
      `user_id=${secondId} email=second@example.com role=user status=active`,
    );

    const again = captureIo();
    expect(await runAdminCli(["demote-admin", "--user-id", secondId], cliEnv, again.io)).toBe(0);
    expect(again.out).toEqual([
      `[openstudy:admin] User is not an Instance Admin; nothing changed (user_id=${secondId}, email=second@example.com).`,
    ]);
    expect((await asUser(runtime, adminId).admin.listUsers()).ok).toBe(true);
  });

  test("refuses to demote the last active Instance Admin or an unknown User", async () => {
    const { runtime, cliEnv, adminId, secondId } = await startWithTwoAdmins();
    expect(await runAdminCli(["disable-user", "--user-id", secondId], cliEnv, captureIo().io)).toBe(
      0,
    );

    const lastAdmin = captureIo();
    expect(await runAdminCli(["demote-admin", "--user-id", adminId], cliEnv, lastAdmin.io)).toBe(1);
    expect(lastAdmin.err).toEqual([
      "[openstudy:admin] Error: Cannot demote the last active Instance Admin.",
    ]);
    expect((await asUser(runtime, adminId).admin.listUsers()).ok).toBe(true);

    const unknown = captureIo();
    expect(
      await runAdminCli(["demote-admin", "--user-id", "no-such-user"], cliEnv, unknown.io),
    ).toBe(1);
    expect(unknown.err).toEqual([
      '[openstudy:admin] Error: No User found with exact ID "no-such-user".',
    ]);
    const missing = captureIo();
    expect(await runAdminCli(["demote-admin"], cliEnv, missing.io)).toBe(1);
    expect(missing.err.join("\n")).toContain("demote-admin requires --user-id <exact-user-id>.");
  });
});
