import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { openDatabase, user as userTable } from "@openstudy/db";
import { hashPassword } from "better-auth/crypto";
import { SESSION_ABSOLUTE_EXPIRY_SECONDS } from "./auth";
import {
  EMAIL_VERIFICATION_RATE_LIMIT_MAX_REQUESTS,
  EMAIL_VERIFICATION_RATE_LIMIT_WINDOW_MS,
  EMAIL_VERIFICATION_TTL_MS,
} from "./email-verification";
import { createInstanceRuntime, type InstanceRuntime } from "./runtime";
import { asUser, createTempDirTracker, createValidLocalEnv } from "./test-helpers";

const tempDirs = createTempDirTracker("openstudy-local-auth-test-");
const runtimes: InstanceRuntime[] = [];

afterEach(() => {
  for (const runtime of runtimes.splice(0)) {
    runtime.close();
  }
  tempDirs.cleanup();
});

function extractCookieHeader(response: Response): string {
  const cookies = response.headers.getSetCookie();
  return cookies
    .map((cookie) => cookie.split(";")[0]?.trim())
    .filter((part): part is string => Boolean(part))
    .join("; ");
}

async function seedLocalAdmin(
  dataDir: string,
  options: { id?: string; email: string; password: string; emailVerified?: boolean },
): Promise<string> {
  const id = options.id ?? crypto.randomUUID();
  const passwordHash = await hashPassword(options.password);
  const conn = openDatabase({ dataDir });
  try {
    const now = new Date();
    conn.db
      .insert(userTable)
      .values({
        id,
        name: "Instance Admin",
        email: options.email.toLowerCase(),
        emailVerified: options.emailVerified ?? false,
        role: "admin",
        disabledAt: null,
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

describe("local invite-only auth, sessions & SMTP password reset", () => {
  test("blocks public registration on /api/auth/sign-up/email", async () => {
    const dir = tempDirs.create();
    const env = createValidLocalEnv(dir);
    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    runtime.bootstrap(env);

    const res = await runtime.handleAuthRequest(
      new Request("https://study.example.com/api/auth/sign-up/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://study.example.com",
        },
        body: JSON.stringify({
          email: "public@example.com",
          password: "very-secure-password-123",
          name: "Public Visitor",
        }),
      }),
    );

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);

    const conn = openDatabase({ dataDir: join(dir, "data") });
    try {
      expect(conn.db.select().from(userTable).all()).toHaveLength(0);
    } finally {
      conn.close();
    }
  });

  test("redeems an expiring single-use invitation without verifying email, sets Secure HttpOnly session cookie, and rejects reuse or expiry", async () => {
    const dir = tempDirs.create();
    const env = createValidLocalEnv(dir);
    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    runtime.bootstrap(env);

    const adminId = await seedLocalAdmin(join(dir, "data"), {
      email: "admin@example.com",
      password: "admin-super-secret-pass",
    });

    const created = await asUser(runtime, adminId).admin.createInvitation({
      email: "Learner@Example.com",
      expiresInHours: 24,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      throw new Error("Expected invitation creation to succeed");
    }

    const preview = runtime.previewInvitation(created.token);
    expect(preview.valid).toBe(true);
    if (!preview.valid) {
      throw new Error("Expected valid invitation preview");
    }
    expect(preview.email).toBe("learner@example.com");

    // Redeem invitation
    const redeemRes = await runtime.redeemInvitation({
      token: created.token,
      name: "Learner One",
      password: "learner-secure-password-123",
      headers: new Headers({
        origin: "https://study.example.com",
      }),
    });
    expect(redeemRes.status).toBe(201);

    // Must set Secure, HttpOnly cookie
    const setCookies = redeemRes.headers.getSetCookie();
    const sessionCookie = setCookies.find((c) => c.includes("session_token"));
    expect(sessionCookie).toBeDefined();
    expect(sessionCookie).toContain("HttpOnly");
    expect(sessionCookie).toContain("Secure");

    const cookieHeader = extractCookieHeader(redeemRes);
    const activeSession = await runtime.getActiveSession(new Headers({ cookie: cookieHeader }));
    expect(activeSession).not.toBeNull();
    expect(activeSession?.user.email).toBe("learner@example.com");
    expect(activeSession?.user.role).toBe("user");
    // Redeeming an invitation MUST NOT mark mailbox verified
    expect(activeSession?.user.emailVerified).toBe(false);

    // Reusing the same invitation MUST fail
    const reuseRes = await runtime.redeemInvitation({
      token: created.token,
      name: "Attacker",
      password: "another-secure-password-123",
      headers: new Headers({ origin: "https://study.example.com" }),
    });
    expect(reuseRes.status).toBe(410);
    expect(runtime.previewInvitation(created.token)).toMatchObject({
      valid: false,
      reason: "used",
    });

    // Expired invitation MUST fail
    const expiredInvite = await asUser(runtime, adminId).admin.createInvitation({
      email: "expired@example.com",
      expiresInHours: 1,
    });
    expect(expiredInvite.ok).toBe(true);
    if (!expiredInvite.ok) {
      throw new Error("Expected invite creation");
    }
    const conn = openDatabase({ dataDir: join(dir, "data") });
    try {
      conn.sqlite
        .query("UPDATE invitation SET expires_at = ? WHERE id = ?")
        .run(Date.now() - 10_000, expiredInvite.id);
    } finally {
      conn.close();
    }

    expect(runtime.previewInvitation(expiredInvite.token)).toMatchObject({
      valid: false,
      reason: "expired",
    });
    const expiredRedeem = await runtime.redeemInvitation({
      token: expiredInvite.token,
      name: "Expired User",
      password: "expired-secure-password-123",
      headers: new Headers({ origin: "https://study.example.com" }),
    });
    expect(expiredRedeem.status).toBe(410);
  });

  test("enforces 7-day absolute session expiry and live active-User verification on protected requests", async () => {
    const dir = tempDirs.create();
    const env = createValidLocalEnv(dir);
    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    runtime.bootstrap(env);

    const adminId = await seedLocalAdmin(join(dir, "data"), {
      email: "admin@example.com",
      password: "admin-super-secret-pass",
    });

    const signInRes = await runtime.handleAuthRequest(
      new Request("https://study.example.com/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://study.example.com",
        },
        body: JSON.stringify({
          email: "admin@example.com",
          password: "admin-super-secret-pass",
        }),
      }),
    );
    expect(signInRes.status).toBe(200);
    const cookieHeader = extractCookieHeader(signInRes);

    const active = await runtime.getActiveSession(new Headers({ cookie: cookieHeader }));
    expect(active).not.toBeNull();
    expect(active?.user.id).toBe(adminId);

    // Check 7-day absolute expiry in DB
    const conn = openDatabase({ dataDir: join(dir, "data") });
    try {
      const storedSession = conn.sqlite
        .query<{ expires_at: number; created_at: number }, [string]>(
          "SELECT expires_at, created_at FROM session WHERE user_id = ? LIMIT 1",
        )
        .get(adminId);
      expect(storedSession).toBeDefined();
      const lifetimeMs = (storedSession?.expires_at ?? 0) - (storedSession?.created_at ?? 0);
      expect(Math.abs(lifetimeMs - SESSION_ABSOLUTE_EXPIRY_SECONDS * 1000)).toBeLessThan(5_000);

      // Disabling the User immediately invalidates the active session on the next check
      conn.sqlite.query("UPDATE user SET disabled_at = ? WHERE id = ?").run(Date.now(), adminId);

      const afterDisable = await runtime.getActiveSession(new Headers({ cookie: cookieHeader }));
      expect(afterDisable).toBeNull();

      // Disabled user MUST also be blocked across Better Auth authenticated endpoints
      const disabledGetSession = await runtime.handleAuthRequest(
        new Request("https://study.example.com/api/auth/get-session", {
          method: "GET",
          headers: { cookie: cookieHeader },
        }),
      );
      expect(await disabledGetSession.json()).toBeNull();

      const disabledUpdateUser = await runtime.handleAuthRequest(
        new Request("https://study.example.com/api/auth/update-user", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://study.example.com",
            cookie: cookieHeader,
          },
          body: JSON.stringify({ name: "Hijacked Name" }),
        }),
      );
      expect(disabledUpdateUser.status).toBe(403);

      const disabledChangePassword = await runtime.handleAuthRequest(
        new Request("https://study.example.com/api/auth/change-password", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://study.example.com",
            cookie: cookieHeader,
          },
          body: JSON.stringify({
            currentPassword: "admin-super-secret-pass",
            newPassword: "should-not-change-pass-123",
          }),
        }),
      );
      expect(disabledChangePassword.status).toBe(403);

      const disabledListSessions = await runtime.handleAuthRequest(
        new Request("https://study.example.com/api/auth/list-sessions", {
          method: "GET",
          headers: { cookie: cookieHeader },
        }),
      );
      expect(disabledListSessions.status).toBe(403);

      // Unused Better Auth endpoints are disabled
      const unusedEndpoint = await runtime.handleAuthRequest(
        new Request("https://study.example.com/api/auth/get-access-token", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://study.example.com",
            cookie: cookieHeader,
          },
          body: JSON.stringify({ providerId: "credential" }),
        }),
      );
      expect(unusedEndpoint.status).toBe(404);

      // Disabled user cannot sign in again
      const blockedSignIn = await runtime.handleAuthRequest(
        new Request("https://study.example.com/api/auth/sign-in/email", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://study.example.com",
          },
          body: JSON.stringify({
            email: "admin@example.com",
            password: "admin-super-secret-pass",
          }),
        }),
      );
      expect(blockedSignIn.status).toBeGreaterThanOrEqual(400);

      // Re-enable user, then backdate session expiresAt past 7 days -> must be rejected
      conn.sqlite.query("UPDATE user SET disabled_at = NULL WHERE id = ?").run(adminId);
      conn.sqlite
        .query("UPDATE session SET expires_at = ? WHERE user_id = ?")
        .run(Date.now() - 1_000, adminId);

      const afterExpiry = await runtime.getActiveSession(new Headers({ cookie: cookieHeader }));
      expect(afterExpiry).toBeNull();
    } finally {
      conn.close();
    }
  });

  test("supports optional SMTP password reset ONLY for verified emails and disables reset when SMTP is unconfigured", async () => {
    // 1. Without SMTP configured -> reset endpoint fails closed
    const dirNoSmtp = tempDirs.create();
    const envNoSmtp = createValidLocalEnv(dirNoSmtp);
    const runtimeNoSmtp = createInstanceRuntime();
    runtimes.push(runtimeNoSmtp);
    runtimeNoSmtp.bootstrap(envNoSmtp);

    expect(runtimeNoSmtp.getAuthMetadata()).toEqual({
      mode: "local",
      passwordResetEnabled: false,
      emailVerificationEnabled: false,
    });

    const disabledResetRes = await runtimeNoSmtp.handleAuthRequest(
      new Request("https://study.example.com/api/auth/request-password-reset", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://study.example.com",
        },
        body: JSON.stringify({
          email: "verified@example.com",
          redirectTo: "https://study.example.com/reset-password",
        }),
      }),
    );
    expect(disabledResetRes.status).toBe(400);

    // 2. With SMTP configured -> sends reset ONLY to verified emails, never unverified
    const sentMessages: Array<{ to: string; subject: string; text: string }> = [];
    const dirWithSmtp = tempDirs.create();
    const envWithSmtp = createValidLocalEnv(dirWithSmtp, {
      OPENSTUDY_SMTP_HOST: "mail.example.com",
      OPENSTUDY_SMTP_PORT: "587",
      OPENSTUDY_SMTP_FROM: "noreply@example.com",
    });

    const runtimeWithSmtp = createInstanceRuntime({
      sendMail: async (message) => {
        sentMessages.push(message);
      },
    });
    runtimes.push(runtimeWithSmtp);
    runtimeWithSmtp.bootstrap(envWithSmtp);

    expect(runtimeWithSmtp.getAuthMetadata()).toEqual({
      mode: "local",
      passwordResetEnabled: true,
      emailVerificationEnabled: true,
    });

    await seedLocalAdmin(join(dirWithSmtp, "data"), {
      email: "unverified@example.com",
      password: "unverified-password-123",
      emailVerified: false,
    });
    await seedLocalAdmin(join(dirWithSmtp, "data"), {
      email: "verified@example.com",
      password: "verified-password-123",
      emailVerified: true,
    });

    // Request for unverified user -> constant 200 anti-enumeration response, ZERO email sent
    const unverifiedRes = await runtimeWithSmtp.handleAuthRequest(
      new Request("https://study.example.com/api/auth/request-password-reset", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://study.example.com",
        },
        body: JSON.stringify({
          email: "unverified@example.com",
          redirectTo: "https://study.example.com/reset-password",
        }),
      }),
    );
    expect(unverifiedRes.status).toBe(200);
    expect(sentMessages).toHaveLength(0);

    // Sign in as verified user BEFORE reset so we can confirm reset revokes active sessions
    const preResetSignIn = await runtimeWithSmtp.handleAuthRequest(
      new Request("https://study.example.com/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://study.example.com",
        },
        body: JSON.stringify({
          email: "verified@example.com",
          password: "verified-password-123",
        }),
      }),
    );
    expect(preResetSignIn.status).toBe(200);
    const preResetCookie = extractCookieHeader(preResetSignIn);
    expect(
      await runtimeWithSmtp.getActiveSession(new Headers({ cookie: preResetCookie })),
    ).not.toBeNull();

    // Request for verified user -> email sent with reset token that works end-to-end
    const verifiedRes = await runtimeWithSmtp.handleAuthRequest(
      new Request("https://study.example.com/api/auth/request-password-reset", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://study.example.com",
        },
        body: JSON.stringify({
          email: "verified@example.com",
          redirectTo: "https://study.example.com/reset-password",
        }),
      }),
    );
    expect(verifiedRes.status).toBe(200);
    expect(sentMessages).toHaveLength(1);
    expect(sentMessages[0]?.to).toBe("verified@example.com");

    const tokenMatch = sentMessages[0]?.text.match(/reset-password\/([A-Za-z0-9_-]+)/);
    expect(tokenMatch?.[1]).toBeDefined();

    // If the user is disabled before redeeming the reset token, redemption MUST be rejected
    const smtpConn = openDatabase({ dataDir: join(dirWithSmtp, "data") });
    try {
      smtpConn.sqlite
        .query("UPDATE user SET disabled_at = ? WHERE email = ?")
        .run(Date.now(), "verified@example.com");
      const disabledResetAttempt = await runtimeWithSmtp.handleAuthRequest(
        new Request("https://study.example.com/api/auth/reset-password", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://study.example.com",
          },
          body: JSON.stringify({
            token: tokenMatch?.[1],
            newPassword: "blocked-disabled-reset-456",
          }),
        }),
      );
      expect(disabledResetAttempt.status).toBe(403);

      // Empty body.token with valid query ?token=... MUST NOT bypass disabled check
      const disabledQueryBypassAttempt = await runtimeWithSmtp.handleAuthRequest(
        new Request(`https://study.example.com/api/auth/reset-password?token=${tokenMatch?.[1]}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://study.example.com",
          },
          body: JSON.stringify({
            token: "",
            newPassword: "blocked-disabled-query-bypass-456",
          }),
        }),
      );
      expect(disabledQueryBypassAttempt.status).toBe(403);
      smtpConn.sqlite
        .query("UPDATE user SET disabled_at = NULL WHERE email = ?")
        .run("verified@example.com");
    } finally {
      smtpConn.close();
    }

    const resetCompleteRes = await runtimeWithSmtp.handleAuthRequest(
      new Request("https://study.example.com/api/auth/reset-password", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://study.example.com",
          cookie: preResetCookie,
        },
        body: JSON.stringify({
          token: tokenMatch?.[1],
          newPassword: "brand-new-secure-password-456",
        }),
      }),
    );
    expect(resetCompleteRes.status).toBe(200);
    expect(resetCompleteRes.headers.getSetCookie()).toEqual(
      expect.arrayContaining([expect.stringContaining("__Host-openstudy-offline-revoked-")]),
    );

    // Pre-existing session MUST be revoked by password reset
    expect(
      await runtimeWithSmtp.getActiveSession(new Headers({ cookie: preResetCookie })),
    ).toBeNull();

    // Verify new password works on sign-in
    const signInNew = await runtimeWithSmtp.handleAuthRequest(
      new Request("https://study.example.com/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://study.example.com",
        },
        body: JSON.stringify({
          email: "verified@example.com",
          password: "brand-new-secure-password-456",
        }),
      }),
    );
    expect(signInNew.status).toBe(200);
  });

  test("does not extend 7-day absolute session expiry on subsequent authenticated requests", async () => {
    const dir = tempDirs.create();
    const env = createValidLocalEnv(dir);
    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    runtime.bootstrap(env);

    const adminId = await seedLocalAdmin(join(dir, "data"), {
      email: "admin@example.com",
      password: "admin-super-secret-pass",
    });

    const signInRes = await runtime.handleAuthRequest(
      new Request("https://study.example.com/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://study.example.com",
        },
        body: JSON.stringify({
          email: "admin@example.com",
          password: "admin-super-secret-pass",
        }),
      }),
    );
    const cookieHeader = extractCookieHeader(signInRes);

    // Backdate expiresAt to 2 days from now (well inside typical 1-day updateAge sliding window)
    const fixedExpiryMs = Date.now() + 2 * 24 * 60 * 60 * 1000;
    const conn = openDatabase({ dataDir: join(dir, "data") });
    try {
      conn.sqlite
        .query("UPDATE session SET expires_at = ? WHERE user_id = ?")
        .run(fixedExpiryMs, adminId);

      const active = await runtime.getActiveSession(new Headers({ cookie: cookieHeader }));
      expect(active).not.toBeNull();

      const afterRow = conn.sqlite
        .query<{ expires_at: number }, [string]>(
          "SELECT expires_at FROM session WHERE user_id = ? LIMIT 1",
        )
        .get(adminId);
      expect(afterRow?.expires_at).toBe(fixedExpiryMs);
    } finally {
      conn.close();
    }
  });

  test("verifies a local User's email via single-use link built from OPENSTUDY_ORIGIN and unlocks emailed password reset", async () => {
    const sentMessages: Array<{ to: string; subject: string; text: string }> = [];
    const dir = tempDirs.create();
    const env = createValidLocalEnv(dir, {
      OPENSTUDY_SMTP_HOST: "mail.example.com",
      OPENSTUDY_SMTP_PORT: "587",
      OPENSTUDY_SMTP_FROM: "noreply@example.com",
    });

    const runtime = createInstanceRuntime({
      sendMail: async (message) => {
        sentMessages.push(message);
      },
    });
    runtimes.push(runtime);
    runtime.bootstrap(env);

    // Built-in Better Auth email verification endpoints are disabled in favor of our single-use flow
    for (const disabledPath of ["/api/auth/send-verification-email", "/api/auth/verify-email"]) {
      const res = await runtime.handleAuthRequest(
        new Request(`https://study.example.com${disabledPath}`, {
          method: disabledPath.endsWith("verify-email") ? "GET" : "POST",
          headers: { origin: "https://study.example.com", "content-type": "application/json" },
          body: disabledPath.endsWith("verify-email")
            ? undefined
            : JSON.stringify({ email: "learner@example.com" }),
        }),
      );
      expect(res.status, disabledPath).toBe(404);
    }

    const adminId = await seedLocalAdmin(join(dir, "data"), {
      email: "admin@example.com",
      password: "admin-super-secret-pass",
    });

    // Invite and redeem a local learner (starts unverified)
    const invite = await asUser(runtime, adminId).admin.createInvitation({
      email: "learner@example.com",
      expiresInHours: 24,
    });
    if (!invite.ok) throw new Error(invite.error);

    const redeemed = await runtime.redeemInvitation({
      token: invite.token,
      name: "Invited Learner",
      password: "initial-learner-password-123",
      headers: new Headers({ origin: "https://study.example.com" }),
    });
    expect(redeemed.status).toBe(201);
    const cookie = extractCookieHeader(redeemed);

    const beforeVerify = await runtime.getActiveSession(new Headers({ cookie }));
    expect(beforeVerify?.user.emailVerified).toBe(false);

    // Before verification: password reset sends no email and stays neutral (200)
    const preReset = await runtime.handleAuthRequest(
      new Request("https://study.example.com/api/auth/request-password-reset", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://study.example.com" },
        body: JSON.stringify({
          email: "learner@example.com",
          redirectTo: "https://study.example.com/reset-password",
        }),
      }),
    );
    expect(preReset.status).toBe(200);
    expect(sentMessages).toHaveLength(0);

    // Request verification email as the signed-in learner
    const admission = await runtime.admit(new Headers({ cookie }));
    if (admission.status !== "admitted") throw new Error(admission.status);

    const requested = await admission.account.requestEmailVerification();
    expect(requested.ok).toBe(true);
    if (!requested.ok) throw new Error(requested.error);
    expect(requested.email).toBe("learner@example.com");
    expect(sentMessages).toHaveLength(1);
    expect(sentMessages[0]?.to).toBe("learner@example.com");

    const linkMatch = sentMessages[0]?.text.match(/https?:\/\/\S+/);
    expect(linkMatch?.[0]).toBeDefined();
    const verificationUrl = new URL(linkMatch?.[0] ?? "");
    expect(verificationUrl.origin).toBe("https://study.example.com");
    const tokenMatch = verificationUrl.pathname.match(/^\/verify-email\/([A-Za-z0-9_-]+)$/);
    expect(tokenMatch?.[1]).toBeDefined();
    const token = tokenMatch?.[1] ?? "";

    // Open/consume verification link -> marks email verified
    const verified = runtime.verifyEmail(token);
    expect(verified).toEqual({ ok: true });

    const afterVerify = await runtime.getActiveSession(new Headers({ cookie }));
    expect(afterVerify?.user.emailVerified).toBe(true);

    // Single-use: reusing the link fails
    expect(runtime.verifyEmail(token)).toMatchObject({
      ok: false,
      status: 404,
      reason: "invalid",
    });

    // Already verified: requesting again returns 409 without sending mail
    expect(await admission.account.requestEmailVerification()).toMatchObject({
      ok: false,
      status: 409,
    });
    expect(sentMessages).toHaveLength(1);

    // Now emailed password reset works end-to-end
    const postReset = await runtime.handleAuthRequest(
      new Request("https://study.example.com/api/auth/request-password-reset", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://study.example.com" },
        body: JSON.stringify({
          email: "learner@example.com",
          redirectTo: "https://study.example.com/reset-password",
        }),
      }),
    );
    expect(postReset.status).toBe(200);
    expect(sentMessages).toHaveLength(2);
    const resetToken = sentMessages[1]?.text.match(/reset-password\/([A-Za-z0-9_-]+)/)?.[1];
    expect(resetToken).toBeDefined();

    const completed = await runtime.handleAuthRequest(
      new Request("https://study.example.com/api/auth/reset-password", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://study.example.com" },
        body: JSON.stringify({
          token: resetToken,
          newPassword: "verified-new-password-456",
        }),
      }),
    );
    expect(completed.status).toBe(200);

    const signInNew = await runtime.handleAuthRequest(
      new Request("https://study.example.com/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://study.example.com" },
        body: JSON.stringify({
          email: "learner@example.com",
          password: "verified-new-password-456",
        }),
      }),
    );
    expect(signInNew.status).toBe(200);
  });

  test("expires verification links, invalidates earlier links on verification, rate-limits per User, blocks disabled Users, surfaces send failures, and disables without SMTP", async () => {
    let clock = Date.now();
    const sentMessages: Array<{ to: string; subject: string; text: string }> = [];
    let failNextSend = false;
    const extractToken = (text: string | undefined): string => {
      const match = text?.match(/\/verify-email\/([A-Za-z0-9_-]+)/);
      if (!match?.[1]) throw new Error(`Missing verification token in: ${text}`);
      return match[1];
    };

    // 1. Without SMTP configured -> both requesting and verifying return 404
    const dirNoSmtp = tempDirs.create();
    const runtimeNoSmtp = createInstanceRuntime();
    runtimes.push(runtimeNoSmtp);
    runtimeNoSmtp.bootstrap(createValidLocalEnv(dirNoSmtp));
    const noSmtpUserId = await seedLocalAdmin(join(dirNoSmtp, "data"), {
      email: "nosmtp@example.com",
      password: "nosmtp-password-123",
    });
    expect(
      await asUser(runtimeNoSmtp, noSmtpUserId).account.requestEmailVerification(),
    ).toMatchObject({ ok: false, status: 404 });
    expect(runtimeNoSmtp.verifyEmail("any-token")).toMatchObject({
      ok: false,
      status: 404,
      reason: "unavailable",
    });

    // 2. With SMTP configured
    const dir = tempDirs.create();
    const runtime = createInstanceRuntime({
      now: () => clock,
      sendMail: async (message) => {
        sentMessages.push(message);
        if (failNextSend) {
          failNextSend = false;
          throw new Error("SMTP connection refused");
        }
      },
    });
    runtimes.push(runtime);
    runtime.bootstrap(
      createValidLocalEnv(dir, {
        OPENSTUDY_SMTP_HOST: "mail.example.com",
        OPENSTUDY_SMTP_PORT: "587",
        OPENSTUDY_SMTP_FROM: "noreply@example.com",
      }),
    );

    const aliceId = await seedLocalAdmin(join(dir, "data"), {
      email: "alice@example.com",
      password: "alice-password-123",
    });
    const bobId = await seedLocalAdmin(join(dir, "data"), {
      email: "bob@example.com",
      password: "bob-password-123",
    });

    // Send failure is surfaced (502) and does not leave a usable verification link behind
    failNextSend = true;
    const failedSend = await asUser(runtime, aliceId).account.requestEmailVerification();
    expect(failedSend).toMatchObject({ ok: false, status: 502 });
    const unsentToken = extractToken(sentMessages.at(-1)?.text);
    expect(runtime.verifyEmail(unsentToken)).toMatchObject({
      ok: false,
      status: 404,
      reason: "invalid",
    });

    // Advance past the rate-limit window so the failed attempt does not affect the burst test
    clock += EMAIL_VERIFICATION_RATE_LIMIT_WINDOW_MS + 1_000;
    sentMessages.length = 0;

    // Rate limiting: per-User burst up to max succeeds, next returns 429 without sending mail
    const aliceTokens: string[] = [];
    for (let i = 0; i < EMAIL_VERIFICATION_RATE_LIMIT_MAX_REQUESTS; i += 1) {
      const res = await asUser(runtime, aliceId).account.requestEmailVerification();
      expect(res.ok, `attempt ${i + 1}`).toBe(true);
      aliceTokens.push(extractToken(sentMessages.at(-1)?.text));
    }
    expect(sentMessages).toHaveLength(EMAIL_VERIFICATION_RATE_LIMIT_MAX_REQUESTS);

    const throttled = await asUser(runtime, aliceId).account.requestEmailVerification();
    expect(throttled.ok).toBe(false);
    if (throttled.ok) throw new Error("Expected rate limit");
    expect(throttled.status).toBe(429);
    expect(throttled.retryAfterSeconds).toBeGreaterThan(0);
    expect(sentMessages).toHaveLength(EMAIL_VERIFICATION_RATE_LIMIT_MAX_REQUESTS);

    // Rate limit is per User: Bob is unaffected
    const bobReq = await asUser(runtime, bobId).account.requestEmailVerification();
    expect(bobReq.ok).toBe(true);
    const bobToken = extractToken(sentMessages.at(-1)?.text);

    // Disabled User cannot request or use a verification link
    const conn = openDatabase({ dataDir: join(dir, "data") });
    try {
      conn.sqlite.query("UPDATE user SET disabled_at = ? WHERE id = ?").run(clock, bobId);
      expect(await asUser(runtime, bobId).account.requestEmailVerification()).toMatchObject({
        ok: false,
        status: 403,
      });
      expect(runtime.verifyEmail(bobToken)).toMatchObject({
        ok: false,
        status: 403,
        reason: "disabled",
      });
      // Re-enable Bob, then expire Bob's link
      conn.sqlite.query("UPDATE user SET disabled_at = NULL WHERE id = ?").run(bobId);
    } finally {
      conn.close();
    }

    // Verifying Alice with her latest token succeeds and invalidates her earlier unused tokens
    const firstAliceToken = aliceTokens[0] ?? "";
    const latestAliceToken = aliceTokens.at(-1) ?? "";
    expect(runtime.verifyEmail(latestAliceToken)).toEqual({ ok: true });
    expect(runtime.verifyEmail(firstAliceToken)).toMatchObject({
      ok: false,
      status: 404,
      reason: "invalid",
    });

    // Expired link fails with 410 expired
    clock += EMAIL_VERIFICATION_TTL_MS + 1_000;
    expect(runtime.verifyEmail(bobToken)).toMatchObject({
      ok: false,
      status: 410,
      reason: "expired",
    });

    // After the rate-limit window has passed, Bob can request a fresh link and verify
    const bobFresh = await asUser(runtime, bobId).account.requestEmailVerification();
    expect(bobFresh.ok).toBe(true);
    expect(runtime.verifyEmail(extractToken(sentMessages.at(-1)?.text))).toEqual({ ok: true });
  });
});
