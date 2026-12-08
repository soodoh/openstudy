import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { openDatabase, user as userTable } from "@openstudy/db";
import { hashPassword } from "better-auth/crypto";
import { formatOidcSubjectKey, OIDC_PROVIDER_ID } from "./auth";
import { type OidcTestStub, startOidcTestStub } from "./oidc-test-stub";
import { createInstanceRuntime, type InstanceRuntime } from "./runtime";
import { asUser, createTempDirTracker, createValidLocalEnv, writeSecretFile } from "./test-helpers";

const tempDirs = createTempDirTracker("openstudy-admin-users-test-");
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

function extractCookieHeader(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0]?.trim())
    .filter((part): part is string => Boolean(part))
    .join("; ");
}

function collectCookieJar(responses: Response[]): string {
  const jar = new Map<string, string>();
  for (const res of responses) {
    for (const raw of res.headers.getSetCookie()) {
      const pair = raw.split(";")[0]?.trim();
      if (!pair) {
        continue;
      }
      const eqIdx = pair.indexOf("=");
      if (eqIdx === -1) {
        continue;
      }
      const name = pair.slice(0, eqIdx);
      const val = pair.slice(eqIdx + 1);
      if (val === "") {
        jar.delete(name);
      } else {
        jar.set(name, val);
      }
    }
  }
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

async function seedLocalUser(
  dataDir: string,
  options: {
    email: string;
    name: string;
    password: string;
    role: "admin" | "user";
    disabled?: boolean;
  },
): Promise<string> {
  const id = crypto.randomUUID();
  const passwordHash = await hashPassword(options.password);
  const conn = openDatabase({ dataDir });
  try {
    const now = new Date();
    conn.db
      .insert(userTable)
      .values({
        id,
        name: options.name,
        email: options.email.toLowerCase(),
        emailVerified: false,
        role: options.role,
        disabledAt: options.disabled ? now : null,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    conn.sqlite
      .query(
        "INSERT INTO account (id, account_id, provider_id, user_id, password, created_at, updated_at) VALUES (?, ?, 'credential', ?, ?, ?, ?)",
      )
      .run(crypto.randomUUID(), id, id, passwordHash, now.getTime(), now.getTime());
    return id;
  } finally {
    conn.close();
  }
}

async function signInLocal(
  runtime: InstanceRuntime,
  email: string,
  password: string,
): Promise<{ response: Response; cookieHeader: string }> {
  const response = await runtime.handleAuthRequest(
    new Request("https://study.example.com/api/auth/sign-in/email", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://study.example.com",
      },
      body: JSON.stringify({ email, password }),
    }),
  );
  return { response, cookieHeader: extractCookieHeader(response) };
}

function createOidcEnv(dir: string, stub: OidcTestStub): Record<string, string> {
  const base = createValidLocalEnv(dir);
  const secretsDir = join(dir, "secrets");
  return {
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
}

async function runOidcFlow(runtime: InstanceRuntime): Promise<{
  callbackRes: Response;
  cookieHeader: string;
}> {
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
        errorCallbackURL: "/sign-in",
        disableRedirect: true,
      }),
    }),
  );
  expect(initRes.status).toBe(200);
  const initBody = (await initRes.json()) as { url: string };
  const authzRes = await fetch(initBody.url, { redirect: "manual" });
  expect(authzRes.status).toBe(302);
  const callbackLocation = authzRes.headers.get("location");
  expect(callbackLocation).toBeDefined();

  const stateCookies = collectCookieJar([initRes]);
  const callbackRes = await runtime.handleAuthRequest(
    new Request(callbackLocation ?? "", {
      method: "GET",
      headers: { cookie: stateCookies },
    }),
  );
  const cookieHeader = collectCookieJar([initRes, callbackRes]);
  return { callbackRes, cookieHeader };
}

describe("Instance Admin user & invitation management", () => {
  test("lists Users for Admins and rejects non-admin callers with 403", async () => {
    const dir = tempDirs.create();
    const env = createValidLocalEnv(dir);
    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    runtime.bootstrap(env);

    const adminId = await seedLocalUser(join(dir, "data"), {
      email: "admin@example.com",
      name: "Primary Admin",
      password: "admin-password-123456",
      role: "admin",
    });
    const learnerId = await seedLocalUser(join(dir, "data"), {
      email: "learner@example.com",
      name: "Ordinary Learner",
      password: "learner-password-123456",
      role: "user",
    });

    const denied = await asUser(runtime, learnerId).admin.listUsers();
    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.status).toBe(403);
    }

    const listed = await asUser(runtime, adminId).admin.listUsers();
    expect(listed.ok).toBe(true);
    if (!listed.ok) {
      throw new Error("Expected Admin listUsers to succeed");
    }
    expect(listed.users).toHaveLength(2);
    expect(listed.users.map((u) => u.email)).toEqual(["admin@example.com", "learner@example.com"]);
    expect(listed.users[0]?.role).toBe("admin");
    expect(listed.users[0]?.status).toBe("active");
    expect(listed.users[0]?.identityProvider).toBe("local");
    expect(listed.users[1]?.role).toBe("user");
  });

  test("promotes and demotes Admins while strictly protecting the last active Instance Admin", async () => {
    const dir = tempDirs.create();
    const env = createValidLocalEnv(dir);
    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    runtime.bootstrap(env);

    const adminId = await seedLocalUser(join(dir, "data"), {
      email: "admin@example.com",
      name: "Sole Admin",
      password: "admin-password-123456",
      role: "admin",
    });
    const learnerId = await seedLocalUser(join(dir, "data"), {
      email: "learner@example.com",
      name: "Learner One",
      password: "learner-password-123456",
      role: "user",
    });
    // Also seed a disabled Admin to verify only ACTIVE Admins count toward protection
    await seedLocalUser(join(dir, "data"), {
      email: "disabled-admin@example.com",
      name: "Disabled Admin",
      password: "disabled-password-123456",
      role: "admin",
      disabled: true,
    });

    // Non-admin cannot promote or demote
    const nonAdminPromote = await asUser(runtime, learnerId).admin.setUserRole(learnerId, "admin");
    expect(nonAdminPromote.ok).toBe(false);
    if (!nonAdminPromote.ok) {
      expect(nonAdminPromote.status).toBe(403);
    }

    // Sole active Admin CANNOT demote or disable themselves
    const blockedDemote = await asUser(runtime, adminId).admin.setUserRole(adminId, "user");
    expect(blockedDemote.ok).toBe(false);
    if (!blockedDemote.ok) {
      expect(blockedDemote.status).toBe(409);
      expect(blockedDemote.error).toContain("last active");
    }

    const blockedDisable = await asUser(runtime, adminId).admin.setUserDisabled(adminId, true);
    expect(blockedDisable.ok).toBe(false);
    if (!blockedDisable.ok) {
      expect(blockedDisable.status).toBe(409);
      expect(blockedDisable.error).toContain("last active");
    }

    // Promote Learner to Admin -> now 2 active Admins exist
    const promoted = await asUser(runtime, adminId).admin.setUserRole(learnerId, "admin");
    expect(promoted.ok).toBe(true);
    if (promoted.ok) {
      expect(promoted.user.role).toBe("admin");
    }

    // Now original Admin CAN be demoted cleanly
    const demoted = await asUser(runtime, learnerId).admin.setUserRole(adminId, "user");
    expect(demoted.ok).toBe(true);
    if (demoted.ok) {
      expect(demoted.user.role).toBe("user");
    }

    // And the newly promoted Admin is now the sole active Admin and cannot be demoted
    const blockedSecondDemote = await asUser(runtime, learnerId).admin.setUserRole(
      learnerId,
      "user",
    );
    expect(blockedSecondDemote.ok).toBe(false);
    if (!blockedSecondDemote.ok) {
      expect(blockedSecondDemote.status).toBe(409);
    }
  });

  test("lists and revokes local invitations and blocks non-admins or revoked redemption", async () => {
    const dir = tempDirs.create();
    const env = createValidLocalEnv(dir);
    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    runtime.bootstrap(env);

    const adminId = await seedLocalUser(join(dir, "data"), {
      email: "admin@example.com",
      name: "Admin",
      password: "admin-password-123456",
      role: "admin",
    });
    const learnerId = await seedLocalUser(join(dir, "data"), {
      email: "learner@example.com",
      name: "Learner",
      password: "learner-password-123456",
      role: "user",
    });

    const created = await asUser(runtime, adminId).admin.createInvitation({
      email: "newcomer@example.com",
      expiresInHours: 48,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      throw new Error("Expected invitation creation to succeed");
    }

    // Non-admin cannot list or revoke invitations
    const deniedList = await asUser(runtime, learnerId).admin.listInvitations();
    expect(deniedList.ok).toBe(false);
    if (!deniedList.ok) {
      expect(deniedList.status).toBe(403);
    }

    const deniedRevoke = await asUser(runtime, learnerId).admin.revokeInvitation(created.id);
    expect(deniedRevoke.ok).toBe(false);
    if (!deniedRevoke.ok) {
      expect(deniedRevoke.status).toBe(403);
    }

    // Admin sees pending invitation without raw token exposure
    const listedBefore = await asUser(runtime, adminId).admin.listInvitations();
    expect(listedBefore.ok).toBe(true);
    if (!listedBefore.ok) {
      throw new Error("Expected listInvitations to succeed");
    }
    expect(listedBefore.invitations).toHaveLength(1);
    expect(listedBefore.invitations[0]?.status).toBe("pending");
    expect(listedBefore.invitations[0]?.email).toBe("newcomer@example.com");

    // Admin revokes the invitation
    const revoked = await asUser(runtime, adminId).admin.revokeInvitation(created.id);
    expect(revoked.ok).toBe(true);
    if (revoked.ok) {
      expect(revoked.invitation.status).toBe("revoked");
      expect(revoked.invitation.revokedAt).not.toBeNull();
    }

    // Preview and redemption MUST reject the revoked token
    const preview = runtime.previewInvitation(created.token);
    expect(preview).toEqual({ valid: false, reason: "revoked" });

    const redeemRes = await runtime.redeemInvitation({
      token: created.token,
      name: "Newcomer",
      password: "newcomer-password-123456",
      headers: new Headers({ origin: "https://study.example.com" }),
    });
    expect(redeemRes.status).toBe(410);
  });

  test("disabling a local User immediately revokes active sessions, blocks sign-in, and re-enabling requires fresh sign-in", async () => {
    const dir = tempDirs.create();
    const env = createValidLocalEnv(dir);
    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    runtime.bootstrap(env);

    const adminId = await seedLocalUser(join(dir, "data"), {
      email: "admin@example.com",
      name: "Admin",
      password: "admin-password-123456",
      role: "admin",
    });
    const learnerId = await seedLocalUser(join(dir, "data"), {
      email: "learner@example.com",
      name: "Learner",
      password: "learner-password-123456",
      role: "user",
    });

    // Learner signs in and has an active session
    const initialSignIn = await signInLocal(
      runtime,
      "learner@example.com",
      "learner-password-123456",
    );
    expect(initialSignIn.response.status).toBe(200);
    const activeBefore = await runtime.getActiveSession(
      new Headers({ cookie: initialSignIn.cookieHeader }),
    );
    expect(activeBefore?.user.id).toBe(learnerId);

    // Admin disables Learner
    const disabled = await asUser(runtime, adminId).admin.setUserDisabled(learnerId, true);
    expect(disabled.ok).toBe(true);
    if (disabled.ok) {
      expect(disabled.user.status).toBe("disabled");
      expect(disabled.user.disabledAt).not.toBeNull();
    }

    // Active browser session is immediately rejected on the next request
    const afterDisableSession = await runtime.getActiveSession(
      new Headers({ cookie: initialSignIn.cookieHeader }),
    );
    expect(afterDisableSession).toBeNull();

    // Subsequent local sign-in is blocked
    const blockedSignIn = await signInLocal(
      runtime,
      "learner@example.com",
      "learner-password-123456",
    );
    expect(blockedSignIn.response.status).toBe(403);

    // Identity binding (credential account) and User row are retained in SQLite
    const conn = openDatabase({ dataDir: join(dir, "data") });
    try {
      const acct = conn.sqlite
        .query<{ id: string }, [string]>("SELECT id FROM account WHERE user_id = ?")
        .all(learnerId);
      expect(acct).toHaveLength(1);
      const sessions = conn.sqlite
        .query<{ id: string }, [string]>("SELECT id FROM session WHERE user_id = ?")
        .all(learnerId);
      expect(sessions).toHaveLength(0);
    } finally {
      conn.close();
    }

    // Re-enabling does NOT restore previously revoked session
    const reenabled = await asUser(runtime, adminId).admin.setUserDisabled(learnerId, false);
    expect(reenabled.ok).toBe(true);
    if (reenabled.ok) {
      expect(reenabled.user.status).toBe("active");
    }

    const oldCookieAfterReenable = await runtime.getActiveSession(
      new Headers({ cookie: initialSignIn.cookieHeader }),
    );
    expect(oldCookieAfterReenable).toBeNull();

    // Fresh sign-in succeeds and keeps exact same User ID
    const freshSignIn = await signInLocal(
      runtime,
      "learner@example.com",
      "learner-password-123456",
    );
    expect(freshSignIn.response.status).toBe(200);
    const freshSession = await runtime.getActiveSession(
      new Headers({ cookie: freshSignIn.cookieHeader }),
    );
    expect(freshSession?.user.id).toBe(learnerId);
  });

  test("disabling an OIDC User revokes active session, blocks OIDC sign-in without recreating User or deleting binding, and re-enabling requires fresh sign-in", async () => {
    const stub = await startOidcTestStub({
      initialUser: {
        sub: "oidc-admin-sub",
        email: "admin@idp.test",
        name: "OIDC Admin",
        emailVerified: true,
      },
    });
    stubs.push(stub);
    restoreFns.push(stub.installScopedFetchTls());

    const dir = tempDirs.create();
    const env = createOidcEnv(dir, stub);
    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    runtime.bootstrap(env);

    // 1. Admin signs in via OIDC and gets promoted in DB (simulating CLI promote-oidc-admin)
    const adminFlow = await runOidcFlow(runtime);
    const adminSession = await runtime.getActiveSession(
      new Headers({ cookie: adminFlow.cookieHeader }),
    );
    expect(adminSession).not.toBeNull();
    const adminId = adminSession?.user.id ?? "";

    const conn = openDatabase({ dataDir: join(dir, "data") });
    try {
      conn.sqlite.query("UPDATE user SET role = 'admin' WHERE id = ?").run(adminId);
    } finally {
      conn.close();
    }

    // 2. Learner signs in via OIDC
    stub.setNextUser({
      sub: "oidc-learner-sub",
      email: "learner@idp.test",
      name: "OIDC Learner",
      emailVerified: true,
    });
    const learnerFlow = await runOidcFlow(runtime);
    const learnerSession = await runtime.getActiveSession(
      new Headers({ cookie: learnerFlow.cookieHeader }),
    );
    expect(learnerSession).not.toBeNull();
    const learnerId = learnerSession?.user.id ?? "";

    // Invitations endpoints return 404 in OIDC mode
    const oidcInvites = await asUser(runtime, adminId).admin.listInvitations();
    expect(oidcInvites.ok).toBe(false);
    if (!oidcInvites.ok) {
      expect(oidcInvites.status).toBe(404);
    }

    // 3. Admin disables OIDC Learner
    const disabled = await asUser(runtime, adminId).admin.setUserDisabled(learnerId, true);
    expect(disabled.ok).toBe(true);

    // Active OIDC session is immediately rejected
    expect(
      await runtime.getActiveSession(new Headers({ cookie: learnerFlow.cookieHeader })),
    ).toBeNull();

    // Subsequent OIDC sign-in attempt is blocked AND does NOT recreate the User
    const blockedOidc = await runOidcFlow(runtime);
    expect(blockedOidc.callbackRes.status).toBe(302);
    expect(blockedOidc.callbackRes.headers.get("location")).toContain("error=");
    expect(
      await runtime.getActiveSession(new Headers({ cookie: blockedOidc.cookieHeader })),
    ).toBeNull();

    // Verify (issuer, subject) account binding and User row are preserved and no duplicate created
    const verifyConn = openDatabase({ dataDir: join(dir, "data") });
    try {
      const users = verifyConn.db.select().from(userTable).all();
      expect(users).toHaveLength(2);
      const binding = verifyConn.sqlite
        .query<{ user_id: string }, [string, string]>(
          "SELECT user_id FROM account WHERE provider_id = ? AND account_id = ?",
        )
        .get(OIDC_PROVIDER_ID, formatOidcSubjectKey(stub.issuer, "oidc-learner-sub"));
      expect(binding?.user_id).toBe(learnerId);
    } finally {
      verifyConn.close();
    }

    // 4. Re-enable Learner -> old session remains dead, fresh OIDC sign-in restores same User ID
    const reenabled = await asUser(runtime, adminId).admin.setUserDisabled(learnerId, false);
    expect(reenabled.ok).toBe(true);

    expect(
      await runtime.getActiveSession(new Headers({ cookie: learnerFlow.cookieHeader })),
    ).toBeNull();

    const freshFlow = await runOidcFlow(runtime);
    const freshSession = await runtime.getActiveSession(
      new Headers({ cookie: freshFlow.cookieHeader }),
    );
    expect(freshSession?.user.id).toBe(learnerId);
  });
});
