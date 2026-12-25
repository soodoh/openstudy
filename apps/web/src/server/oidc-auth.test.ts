import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { openDatabase } from "@openstudy/db";
import { formatOidcSubjectKey, OIDC_PROVIDER_ID } from "./auth";
import { type OidcTestStub, startOidcTestStub } from "./oidc-test-stub";
import { createInstanceRuntime, type InstanceRuntime } from "./runtime";
import { createTempDirTracker, createValidLocalEnv, writeSecretFile } from "./test-helpers";

const tempDirs = createTempDirTracker("openstudy-oidc-auth-test-");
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

async function runOidcFlow(
  runtime: InstanceRuntime,
  options?: { tamperState?: boolean },
): Promise<{
  initRes: Response;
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

  if (initRes.status !== 200) {
    return { initRes, callbackRes: initRes, cookieHeader: "" };
  }

  const initBody = (await initRes.json()) as { url: string };
  const authzRes = await fetch(initBody.url, { redirect: "manual" });
  expect(authzRes.status).toBe(302);
  const callbackLocation = authzRes.headers.get("location");
  expect(callbackLocation).toBeDefined();

  const callbackUrl = new URL(callbackLocation ?? "");
  if (options?.tamperState) {
    callbackUrl.searchParams.set("state", "tampered-state-value");
  }

  const stateCookies = collectCookieJar([initRes]);
  const callbackRes = await runtime.handleAuthRequest(
    new Request(callbackUrl.toString(), {
      method: "GET",
      headers: {
        cookie: stateCookies,
      },
    }),
  );

  const cookieHeader = collectCookieJar([initRes, callbackRes]);
  return { initRes, callbackRes, cookieHeader };
}

describe("OIDC authentication (ADR-0001)", () => {
  test("verifies PKCE/state/nonce/ID token, binds (issuer, subject), auto-provisions non-admin User, preserves ownership across email change, and refuses colliding email for different subject", async () => {
    const stub = await startOidcTestStub({
      initialUser: {
        sub: "sub-alice-001",
        email: "alice@example.com",
        name: "Alice Learner",
        emailVerified: true,
        // IdP claims must NEVER grant OpenStudy admin status
        extraClaims: {
          role: "admin",
          groups: ["admin", "openstudy-admins"],
          is_admin: true,
        },
      },
    });
    stubs.push(stub);
    restoreFns.push(stub.installScopedFetchTls());

    const dir = tempDirs.create();
    const env = createOidcEnv(dir, stub);
    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    runtime.bootstrap(env);

    // 1. First sign-in: auto-provisions ordinary non-admin User
    const first = await runOidcFlow(runtime);
    expect(first.callbackRes.status).toBe(302);
    expect(first.callbackRes.headers.get("location")).toContain("/app");

    // Verify PKCE S256, state, and nonce were sent to IdP
    const recorded = stub.recordedAuthRequests[0];
    expect(recorded?.codeChallengeMethod).toBe("S256");
    expect(recorded?.codeChallenge).toBeTruthy();
    expect(recorded?.state).toBeTruthy();
    expect(recorded?.nonce).toBeTruthy();

    // Verify Secure + HttpOnly session cookie
    const sessionCookie = first.callbackRes.headers
      .getSetCookie()
      .find((c) => c.includes("session_token"));
    expect(sessionCookie).toBeDefined();
    expect(sessionCookie).toContain("HttpOnly");
    expect(sessionCookie).toContain("Secure");

    const firstSession = await runtime.getActiveSession(
      new Headers({ cookie: first.cookieHeader }),
    );
    expect(firstSession).not.toBeNull();
    expect(firstSession?.user.email).toBe("alice@example.com");
    expect(firstSession?.user.role).toBe("user");
    const aliceUserId = firstSession?.user.id ?? "";
    expect(aliceUserId.length).toBeGreaterThan(0);

    // Verify strict (issuer, subject) binding in account table
    const conn = openDatabase({ dataDir: join(dir, "data") });
    try {
      const boundAccount = conn.sqlite
        .query<{ provider_id: string; account_id: string; user_id: string }, [string]>(
          "SELECT provider_id, account_id, user_id FROM account WHERE user_id = ? LIMIT 1",
        )
        .get(aliceUserId);
      expect(boundAccount).toEqual({
        provider_id: OIDC_PROVIDER_ID,
        account_id: formatOidcSubjectKey(stub.issuer, "sub-alice-001"),
        user_id: aliceUserId,
      });
    } finally {
      conn.close();
    }

    // 2. Email change for the SAME subject -> preserves exact immutable User ID!
    stub.setNextUser({
      sub: "sub-alice-001",
      email: "alice-renamed@example.com",
      name: "Alice Renamed",
      emailVerified: true,
    });
    const second = await runOidcFlow(runtime);
    expect(second.callbackRes.status).toBe(302);
    expect(second.callbackRes.headers.get("location")).toContain("/app");

    const secondSession = await runtime.getActiveSession(
      new Headers({ cookie: second.cookieHeader }),
    );
    expect(secondSession?.user.id).toBe(aliceUserId);
    expect(secondSession?.user.email).toBe("alice-renamed@example.com");
    expect(secondSession?.user.role).toBe("user");

    // 3. Different subject with colliding email -> MUST refuse merge & issue NO session!
    stub.setNextUser({
      sub: "sub-impostor-999",
      email: "alice-renamed@example.com",
      name: "Impostor",
      emailVerified: true,
    });
    const collision = await runOidcFlow(runtime);
    expect(collision.callbackRes.status).toBe(302);
    expect(collision.callbackRes.headers.get("location")).toContain("error=");
    expect(collision.callbackRes.headers.get("location")).not.toContain("/app");

    const collisionSession = await runtime.getActiveSession(
      new Headers({ cookie: collision.cookieHeader }),
    );
    expect(collisionSession).toBeNull();

    // 4. Provision second distinct user Bob, then have Alice change email to Bob's email ->
    // Alice MUST still sign in under Alice's own User ID without crashing or touching Bob!
    stub.setNextUser({
      sub: "sub-bob-002",
      email: "bob@example.com",
      name: "Bob Learner",
      emailVerified: true,
    });
    const bobSignIn = await runOidcFlow(runtime);
    expect(bobSignIn.callbackRes.status).toBe(302);
    const bobSession = await runtime.getActiveSession(
      new Headers({ cookie: bobSignIn.cookieHeader }),
    );
    expect(bobSession?.user.email).toBe("bob@example.com");
    expect(bobSession?.user.id).not.toBe(aliceUserId);

    stub.setNextUser({
      sub: "sub-alice-001",
      email: "bob@example.com",
      name: "Alice Colliding",
      emailVerified: true,
    });
    const aliceCollidingEmail = await runOidcFlow(runtime);
    expect(aliceCollidingEmail.callbackRes.status).toBe(302);
    expect(aliceCollidingEmail.callbackRes.headers.get("location")).toContain("/app");
    const aliceAfterCollision = await runtime.getActiveSession(
      new Headers({ cookie: aliceCollidingEmail.cookieHeader }),
    );
    expect(aliceAfterCollision?.user.id).toBe(aliceUserId);
    expect(aliceAfterCollision?.user.email).toBe("alice-renamed@example.com");
  });

  test("fails closed on missing jwks_uri, mismatched issuer, non-HTTPS discovery endpoints, forged signature, wrong nonce, wrong audience, missing id_token, and tampered state", async () => {
    for (const [label, faults] of [
      ["missing jwks_uri", { omitJwksUri: true }],
      [
        "mismatched discovery issuer",
        { overrideDiscoveryIssuer: "https://wrong-issuer.example.com" },
      ],
      ["non-HTTPS token_endpoint", { httpTokenEndpoint: true }],
      ["non-HTTPS jwks_uri", { httpJwksUri: true }],
    ] as const) {
      const stub = await startOidcTestStub({ faults });
      stubs.push(stub);
      restoreFns.push(stub.installScopedFetchTls());
      const dir = tempDirs.create();
      const runtime = createInstanceRuntime();
      runtimes.push(runtime);
      runtime.bootstrap(createOidcEnv(dir, stub));

      const { initRes } = await runOidcFlow(runtime);
      expect(initRes.status, label).toBeGreaterThanOrEqual(400);
    }

    // Callback route (/callback/:id) MUST also fail closed if discovery is invalid at callback time
    {
      const stub = await startOidcTestStub({ faults: { httpTokenEndpoint: true } });
      stubs.push(stub);
      restoreFns.push(stub.installScopedFetchTls());
      const dir = tempDirs.create();
      const runtime = createInstanceRuntime();
      runtimes.push(runtime);
      runtime.bootstrap(createOidcEnv(dir, stub));

      const cbRes = await runtime.handleAuthRequest(
        new Request("https://study.example.com/api/auth/callback/oidc?code=abc&state=xyz", {
          method: "GET",
        }),
      );
      expect(cbRes.status).toBe(503);
    }

    // Valid discovery, then fault-injected callback verification failures
    const stub = await startOidcTestStub();
    stubs.push(stub);
    restoreFns.push(stub.installScopedFetchTls());
    const dir = tempDirs.create();
    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    runtime.bootstrap(createOidcEnv(dir, stub));

    for (const [label, faults, tamperState] of [
      ["forged signature", { signWithWrongKey: true }, false],
      ["wrong nonce", { overrideIdTokenNonce: "wrong-nonce-value" }, false],
      ["wrong audience", { overrideIdTokenAudience: "other-client-id" }, false],
      ["missing id_token", { omitIdToken: true }, false],
      ["tampered state", {}, true],
    ] as const) {
      stub.setFaults(faults);
      const result = await runOidcFlow(runtime, { tamperState });
      expect(result.callbackRes.status, label).toBe(302);
      expect(result.callbackRes.headers.get("location"), label).toContain("error=");
      const session = await runtime.getActiveSession(new Headers({ cookie: result.cookieHeader }));
      expect(session, label).toBeNull();
    }
  });

  test("disables local email/password fallback, self-service linking, and direct client idToken sign-in in OIDC mode, and blocks disabled Users without recreating them", async () => {
    const stub = await startOidcTestStub();
    stubs.push(stub);
    restoreFns.push(stub.installScopedFetchTls());

    const dir = tempDirs.create();
    const runtime = createInstanceRuntime({
      sendMail: async () => {
        throw new Error("SMTP must not be used in OIDC mode");
      },
    });
    runtimes.push(runtime);
    runtime.bootstrap({
      ...createOidcEnv(dir, stub),
      OPENSTUDY_SMTP_HOST: "mail.example.com",
      OPENSTUDY_SMTP_PORT: "587",
      OPENSTUDY_SMTP_FROM: "noreply@example.com",
    });

    // Email verification and password reset are unavailable in OIDC mode even with SMTP configured
    expect(runtime.getAuthMetadata()).toEqual({
      mode: "oidc",
      passwordResetEnabled: false,
      emailVerificationEnabled: false,
    });
    expect(runtime.verifyEmail("any-token")).toMatchObject({
      ok: false,
      status: 404,
      reason: "unavailable",
    });

    // Local email/password sign-in fallback MUST be blocked
    const localSignIn = await runtime.handleAuthRequest(
      new Request("https://study.example.com/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://study.example.com",
        },
        body: JSON.stringify({ email: "alice@example.com", password: "password-123456" }),
      }),
    );
    expect(localSignIn.status).toBe(403);

    // Direct client-submitted idToken sign-in MUST be blocked
    const directIdToken = await runtime.handleAuthRequest(
      new Request("https://study.example.com/api/auth/sign-in/social", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://study.example.com",
        },
        body: JSON.stringify({
          provider: OIDC_PROVIDER_ID,
          idToken: { token: "fake.jwt.token" },
        }),
      }),
    );
    expect(directIdToken.status).toBe(400);

    // Self-service account linking MUST be blocked
    const linkSocial = await runtime.handleAuthRequest(
      new Request("https://study.example.com/api/auth/link-social", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://study.example.com",
        },
        body: JSON.stringify({ provider: OIDC_PROVIDER_ID }),
      }),
    );
    expect(linkSocial.status).toBe(403);

    // Sign in via OIDC, verify email verification request is rejected, then disable user and verify OIDC cannot sign in OR recreate the user
    const first = await runOidcFlow(runtime);
    const admission = await runtime.admit(new Headers({ cookie: first.cookieHeader }));
    if (admission.status !== "admitted") throw new Error(admission.status);
    expect(await admission.account.requestEmailVerification()).toMatchObject({
      ok: false,
      status: 404,
    });
    const userId = admission.session.user.id;

    const conn = openDatabase({ dataDir: join(dir, "data") });
    try {
      conn.sqlite.query("UPDATE user SET disabled_at = ? WHERE id = ?").run(Date.now(), userId);

      // Existing session immediately rejected
      expect(
        await runtime.getActiveSession(new Headers({ cookie: first.cookieHeader })),
      ).toBeNull();

      // Re-signing in via OIDC with changed name/email is rejected and does NOT mutate
      // the disabled User's profile or create a second User
      stub.setNextUser({
        sub: "oidc-sub-alice",
        email: "mutated-while-disabled@example.com",
        name: "Mutated While Disabled",
        emailVerified: true,
      });
      const retry = await runOidcFlow(runtime);
      expect(retry.callbackRes.status).toBe(302);
      expect(retry.callbackRes.headers.get("location")).toContain("error=");
      expect(
        await runtime.getActiveSession(new Headers({ cookie: retry.cookieHeader })),
      ).toBeNull();

      const countRow = conn.sqlite
        .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM user")
        .get();
      expect(countRow?.count).toBe(1);

      const userRow = conn.sqlite
        .query<{ email: string; name: string }, [string]>(
          "SELECT email, name FROM user WHERE id = ?",
        )
        .get(userId);
      expect(userRow?.email).toBe("alice@example.com");
      expect(userRow?.name).toBe("Alice Learner");
    } finally {
      conn.close();
    }
  });
});
