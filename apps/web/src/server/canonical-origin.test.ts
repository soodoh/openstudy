// The Instance trusts only its configured OPENSTUDY_ORIGIN (#133). Behind a proxy, the request URL
// the server sees is rebuilt from the client's `Host`, and clients can send any `X-Forwarded-*` or
// `Forwarded` header, so neither may shape a generated link or satisfy an Origin/CSRF check.

import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { openDatabase, user as userTable } from "@openstudy/db";
import { hashPassword } from "better-auth/crypto";
import { callAppApi } from "./app-api/test-harness";
import { OIDC_PROVIDER_ID } from "./auth";
import { type OidcTestStub, startOidcTestStub } from "./oidc-test-stub";
import { createInstanceRuntime, type InstanceRuntime } from "./runtime";
import { type InstanceRuntimeHandle, registerGlobalInstanceRuntime } from "./runtime-registry";
import { createTempDirTracker, createValidLocalEnv, writeSecretFile } from "./test-helpers";

const ORIGIN = "https://study.example.com";
const SPOOFED_HOST = "evil.example";
const GLOBAL_RUNTIME_KEY = Symbol.for("openstudy.instanceRuntime");

/** What a client can put on a request to make it look like it arrived for another origin. */
const SPOOFED_FORWARDING_HEADERS = {
  host: SPOOFED_HOST,
  "x-forwarded-host": SPOOFED_HOST,
  "x-forwarded-proto": "http",
  "x-forwarded-port": "8080",
  forwarded: `for=203.0.113.7;host=${SPOOFED_HOST};proto=http`,
} as const;

const tempDirs = createTempDirTracker("openstudy-canonical-origin-test-");
const runtimes: InstanceRuntime[] = [];
const stubs: OidcTestStub[] = [];
const restoreFns: Array<() => void> = [];
const previousRuntime = (globalThis as Record<symbol, InstanceRuntimeHandle | undefined>)[
  GLOBAL_RUNTIME_KEY
];

afterEach(() => {
  (globalThis as Record<symbol, InstanceRuntimeHandle | undefined>)[GLOBAL_RUNTIME_KEY] =
    previousRuntime;
  for (const restore of restoreFns.splice(0)) restore();
  for (const runtime of runtimes.splice(0)) runtime.close();
  for (const stub of stubs.splice(0)) stub.stop();
  tempDirs.cleanup();
});

/** A request as the server sees it when the client sent a spoofed `Host`. */
function spoofedRequest(path: string, init: RequestInit & { headers?: Record<string, string> }) {
  return new Request(`http://${SPOOFED_HOST}${path}`, {
    ...init,
    headers: { ...SPOOFED_FORWARDING_HEADERS, ...init.headers },
  });
}

async function seedAdmin(
  dataDir: string,
  email: string,
  password: string,
  emailVerified = true,
): Promise<void> {
  const id = crypto.randomUUID();
  const passwordHash = await hashPassword(password);
  const conn = openDatabase({ dataDir });
  try {
    const now = new Date();
    conn.db
      .insert(userTable)
      .values({
        id,
        name: "Instance Admin",
        email,
        emailVerified,
        role: "admin",
        createdAt: now,
        updatedAt: now,
      })
      .run();
    conn.sqlite
      .query(
        "INSERT INTO account (id, account_id, provider_id, user_id, password, created_at, updated_at) VALUES (?, ?, 'credential', ?, ?, ?, ?)",
      )
      .run(crypto.randomUUID(), id, id, passwordHash, now.getTime(), now.getTime());
  } finally {
    conn.close();
  }
}

async function signIn(runtime: InstanceRuntime, email: string, password: string): Promise<string> {
  const response = await runtime.handleAuthRequest(
    new Request(`${ORIGIN}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ email, password }),
    }),
  );
  expect(response.status).toBe(200);
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ");
}

async function startLocalInstance(options?: {
  readonly sentMail?: Array<{ to: string; text: string }>;
  readonly adminEmailVerified?: boolean;
}) {
  const dir = tempDirs.create();
  const runtime = createInstanceRuntime({
    sendMail: async (message) => {
      options?.sentMail?.push(message);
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
  registerGlobalInstanceRuntime(runtime);
  await seedAdmin(
    join(dir, "data"),
    "admin@example.com",
    "admin-password-123456",
    options?.adminEmailVerified ?? true,
  );
  const adminCookie = await signIn(runtime, "admin@example.com", "admin-password-123456");
  return { runtime, adminCookie };
}

describe("generated links use the configured origin", () => {
  test("an invitation link ignores a spoofed Host and forwarding headers", async () => {
    const { adminCookie } = await startLocalInstance();

    const response = await callAppApi(
      spoofedRequest("/api/admin/invitations", {
        method: "POST",
        headers: { cookie: adminCookie, origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ email: "learner@example.com" }),
      }),
    );

    expect(response.status).toBe(201);
    const { invitation } = (await response.json()) as {
      invitation: { token: string; inviteUrl: string };
    };
    expect(invitation.inviteUrl).toBe(`${ORIGIN}/invite/${invitation.token}`);
  });

  test("an emailed verification link ignores a spoofed Host and forwarding headers", async () => {
    const sentMail: Array<{ to: string; text: string }> = [];
    const { adminCookie } = await startLocalInstance({ sentMail, adminEmailVerified: false });

    const response = await callAppApi(
      spoofedRequest("/api/email-verification", {
        method: "POST",
        headers: { cookie: adminCookie, origin: ORIGIN },
      }),
    );

    expect(response.status).toBe(200);
    expect(sentMail).toHaveLength(1);
    const link = sentMail[0]?.text.match(/https?:\/\/\S+/)?.[0] ?? "";
    expect(new URL(link).origin).toBe(ORIGIN);
    expect(new URL(link).pathname).toMatch(/^\/verify-email\/[A-Za-z0-9_-]+$/);
    expect(sentMail[0]?.text).not.toContain(SPOOFED_HOST);
  });
});

describe("password reset links use the configured origin", () => {
  test("the emailed reset link ignores a spoofed Host and forwarding headers", async () => {
    const sentMail: Array<{ to: string; text: string }> = [];
    const { runtime } = await startLocalInstance({ sentMail });

    const response = await runtime.handleAuthRequest(
      spoofedRequest("/api/auth/request-password-reset", {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ email: "admin@example.com", redirectTo: "/reset-password" }),
      }),
    );

    expect(response.status).toBe(200);
    expect(sentMail).toHaveLength(1);
    const link = sentMail[0]?.text.match(/https?:\/\/\S+/)?.[0] ?? "";
    expect(new URL(link).origin).toBe(ORIGIN);
    expect(new URL(link).pathname).toStartWith("/api/auth/reset-password/");
    expect(sentMail[0]?.text).not.toContain(SPOOFED_HOST);
  });

  test("a redirect to the spoofed host is refused even when the forwarding headers name it", async () => {
    const sentMail: Array<{ to: string; text: string }> = [];
    const { runtime } = await startLocalInstance({ sentMail });

    const response = await runtime.handleAuthRequest(
      spoofedRequest("/api/auth/request-password-reset", {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({
          email: "admin@example.com",
          redirectTo: `https://${SPOOFED_HOST}/reset-password`,
        }),
      }),
    );

    expect(response.status).toBe(403);
    expect(sentMail).toHaveLength(0);
  });
});

describe("OIDC callbacks use the configured origin", () => {
  test("the redirect_uri sent to the IdP and the post-callback redirect ignore spoofed headers", async () => {
    const stub = await startOidcTestStub();
    stubs.push(stub);
    restoreFns.push(stub.installScopedFetchTls());
    const dir = tempDirs.create();
    const runtime = createInstanceRuntime();
    runtimes.push(runtime);
    runtime.bootstrap({
      ...createValidLocalEnv(dir),
      OPENSTUDY_AUTH_MODE: "oidc",
      OPENSTUDY_OIDC_ISSUER: stub.issuer,
      OPENSTUDY_OIDC_CLIENT_ID: stub.clientId,
      OPENSTUDY_OIDC_CLIENT_SECRET_FILE: writeSecretFile(
        join(dir, "secrets"),
        "oidc_client_secret",
        stub.clientSecret,
      ),
    });

    const start = await runtime.handleAuthRequest(
      spoofedRequest("/api/auth/sign-in/social", {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({
          provider: OIDC_PROVIDER_ID,
          callbackURL: "/app",
          errorCallbackURL: "/sign-in",
          disableRedirect: true,
        }),
      }),
    );
    expect(start.status).toBe(200);
    const { url } = (await start.json()) as { url: string };
    const redirectUri = new URL(url).searchParams.get("redirect_uri") ?? "";
    expect(new URL(redirectUri).origin).toBe(ORIGIN);

    // The IdP sends the browser back to that redirect_uri; the callback still arrives with spoofed
    // headers, and the code exchange must present the same canonical redirect_uri to succeed.
    const authorize = await fetch(url, { redirect: "manual" });
    const callback = new URL(authorize.headers.get("location") ?? "");
    expect(callback.origin).toBe(ORIGIN);
    const stateCookies = start.headers
      .getSetCookie()
      .map((cookie) => cookie.split(";")[0]?.trim())
      .join("; ");
    const finished = await runtime.handleAuthRequest(
      spoofedRequest(`${callback.pathname}${callback.search}`, {
        method: "GET",
        headers: { cookie: stateCookies },
      }),
    );

    expect(finished.status).toBe(302);
    const location = finished.headers.get("location") ?? "";
    expect(location).not.toContain("error=");
    expect(new URL(location, ORIGIN).origin).toBe(ORIGIN);
    expect(stub.recordedAuthRequests[0]?.redirectUri).toBe(redirectUri);
  });
});

describe("Origin and CSRF checks compare against the configured origin only", () => {
  const forgedSources: ReadonlyArray<readonly [string, Record<string, string>]> = [
    ["an Origin naming the spoofed host", { origin: `https://${SPOOFED_HOST}` }],
    ["an Origin on the canonical host over http", { origin: "http://study.example.com" }],
    ["a Referer from the spoofed host", { referer: `https://${SPOOFED_HOST}/app/admin` }],
    ["an opaque Origin", { origin: "null", "sec-fetch-site": "same-origin" }],
  ];

  test.each(forgedSources)(
    "an app API write with %s is rejected whatever the forwarding headers say",
    async (_label, source) => {
      const { runtime, adminCookie } = await startLocalInstance();

      const response = await callAppApi(
        spoofedRequest("/api/admin/invitations", {
          method: "POST",
          headers: { cookie: adminCookie, "content-type": "application/json", ...source },
          body: JSON.stringify({ email: "learner@example.com" }),
        }),
      );

      expect(response.status).toBe(403);
      const admission = await runtime.admit(new Headers({ cookie: adminCookie }));
      if (admission.status !== "admitted") throw new Error(admission.status);
      expect(await admission.admin.listInvitations()).toMatchObject({
        ok: true,
        invitations: [],
      });
    },
  );

  test.each(forgedSources)(
    "a Better Auth write with %s is rejected whatever the forwarding headers say",
    async (_label, source) => {
      const { runtime, adminCookie } = await startLocalInstance();

      const response = await runtime.handleAuthRequest(
        spoofedRequest("/api/auth/sign-out", {
          method: "POST",
          headers: { cookie: adminCookie, ...source },
        }),
      );

      expect(response.status).toBe(403);
      expect(await runtime.getActiveSession(new Headers({ cookie: adminCookie }))).not.toBeNull();
    },
  );

  test("the canonical Origin is accepted even when Host and forwarding headers disagree", async () => {
    const { runtime, adminCookie } = await startLocalInstance();

    const response = await runtime.handleAuthRequest(
      spoofedRequest("/api/auth/sign-out", {
        method: "POST",
        headers: { cookie: adminCookie, origin: ORIGIN },
      }),
    );

    expect(response.status).toBe(200);
    expect(await runtime.getActiveSession(new Headers({ cookie: adminCookie }))).toBeNull();
  });
});
