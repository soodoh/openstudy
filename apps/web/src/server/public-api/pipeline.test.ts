import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { openDatabase } from "@openstudy/db";
import { loadInstanceConfig } from "../config";
import { handleListPersonalAccessTokensRequest, requireAdminApiRequest } from "../route-helpers";
import { createInstanceRuntime } from "../runtime";
import { type InstanceRuntimeHandle, registerGlobalInstanceRuntime } from "../runtime-registry";
import { asUser, createTempDirTracker, createValidLocalEnv } from "../test-helpers";
import { createPublicApi } from "./index";
import {
  createPublicApiHarnessTracker,
  PUBLIC_API_TEST_ORIGIN,
  type PublicApiHarness,
} from "./test-harness";

const DAY_MS = 24 * 60 * 60 * 1000;
const GLOBAL_RUNTIME_KEY = Symbol.for("openstudy.instanceRuntime");
const globals = globalThis as Record<symbol, InstanceRuntimeHandle | undefined>;
const previousRuntime = globals[GLOBAL_RUNTIME_KEY];

const harnesses = createPublicApiHarnessTracker("openstudy-public-api-pipeline-");
const tempDirs = createTempDirTracker("openstudy-public-api-direct-");

afterEach(() => {
  setSystemTime();
  globals[GLOBAL_RUNTIME_KEY] = previousRuntime;
  harnesses.cleanup();
  tempDirs.cleanup();
});

const UNAUTHORIZED_BODY = {
  type: "urn:openstudy:problem:unauthorized",
  title: "Unauthorized",
  status: 401,
  detail: "A valid personal access token is required as an Authorization: Bearer credential.",
  code: "unauthorized",
};

async function aliceWithDeck(harness: PublicApiHarness): Promise<string> {
  const alice = await harness.seedUser({ role: "admin" });
  const created = harness
    .actAs(alice)
    .collection.createDeck({ id: "deck-biology", name: "Biology" });
  expect(created.ok).toBe(true);
  return alice;
}

function lastUsedAt(harness: PublicApiHarness, userId: string, tokenId: string): string | null {
  const listed = harness.actAs(userId).account.listPersonalAccessTokens();
  if (!listed.ok) throw new Error(listed.error);
  const token = listed.tokens.find((candidate) => candidate.id === tokenId);
  if (!token) throw new Error("PAT not listed");
  return token.lastUsedAt;
}

function tokenStatus(harness: PublicApiHarness, userId: string, tokenId: string): string {
  const listed = harness.actAs(userId).account.listPersonalAccessTokens();
  if (!listed.ok) throw new Error(listed.error);
  return listed.tokens.find((candidate) => candidate.id === tokenId)?.status ?? "missing";
}

async function expectUnauthorized(response: Response, secret?: string): Promise<void> {
  expect(response.status).toBe(401);
  expect(response.headers.get("content-type")).toBe("application/problem+json");
  expect(response.headers.get("www-authenticate")).toStartWith('Bearer realm="openstudy"');
  const text = await response.text();
  expect(JSON.parse(text)).toEqual(UNAUTHORIZED_BODY);
  if (secret) {
    const echoed = [text, ...[...response.headers.values()]].join("\n");
    expect(echoed).not.toContain(secret);
    expect(echoed).not.toContain(secret.slice(4));
  }
}

describe("public API authentication", () => {
  test("missing or malformed credentials return 401 problem+json", async () => {
    const harness = await harnesses.start();
    const alice = await aliceWithDeck(harness);
    const { secret } = harness.mintToken(alice, ["decks:read"]);

    const missing = await harness.request("/decks/deck-biology");
    await expectUnauthorized(missing);
    expect(missing.headers.get("www-authenticate")).toBe('Bearer realm="openstudy"');

    for (const authorization of [
      `Basic ${btoa(`alice:${secret}`)}`,
      "Bearer",
      `Bearer ${secret} extra`,
      `Token ${secret}`,
      `Bearer ${secret.slice(0, -1)}`,
      "Bearer osp_not-a-token",
    ]) {
      const response = await harness.request("/decks/deck-biology", {
        headers: { authorization },
      });
      await expectUnauthorized(response, secret);
      expect(response.headers.get("www-authenticate")).toBe(
        'Bearer realm="openstudy", error="invalid_token"',
      );
    }
  });

  test("the Bearer scheme is case-insensitive", async () => {
    const harness = await harnesses.start();
    const alice = await aliceWithDeck(harness);
    const { secret } = harness.mintToken(alice, ["decks:read"]);

    const response = await harness.request("/decks/deck-biology", {
      headers: { authorization: `bearer ${secret}` },
    });

    expect(response.status).toBe(200);
  });

  test("an unknown, expired, or revoked PAT returns 401 without echoing it", async () => {
    const harness = await harnesses.start();
    const alice = await aliceWithDeck(harness);
    const unknown = `osp_${"A".repeat(43)}`;
    const expiring = harness.mintToken(alice, ["decks:read"], { expiresInDays: 1 });
    const revoked = harness.mintToken(alice, ["decks:read"]);
    expect(harness.actAs(alice).account.revokePersonalAccessToken(revoked.id).ok).toBe(true);

    await expectUnauthorized(
      await harness.request("/decks/deck-biology", { token: unknown }),
      unknown,
    );
    await expectUnauthorized(
      await harness.request("/decks/deck-biology", { token: revoked.secret }),
      revoked.secret,
    );
    expect((await harness.request("/decks/deck-biology", { token: expiring.secret })).status).toBe(
      200,
    );
    setSystemTime(new Date(Date.now() + DAY_MS));
    await expectUnauthorized(
      await harness.request("/decks/deck-biology", { token: expiring.secret }),
      expiring.secret,
    );
  });

  test("each authenticated request records the PAT's last-used time", async () => {
    const harness = await harnesses.start();
    const alice = await aliceWithDeck(harness);
    const token = harness.mintToken(alice, ["decks:read"]);
    expect(lastUsedAt(harness, alice, token.id)).toBeNull();

    setSystemTime(new Date("2026-05-01T10:00:00.000Z"));
    await harness.request("/decks/deck-biology", { token: token.secret });
    expect(lastUsedAt(harness, alice, token.id)).toBe("2026-05-01T10:00:00.000Z");

    setSystemTime(new Date("2026-05-02T11:00:00.000Z"));
    await harness.request("/decks/deck-missing", { token: token.secret });
    expect(lastUsedAt(harness, alice, token.id)).toBe("2026-05-02T11:00:00.000Z");
  });

  test("a rejected credential does not record use", async () => {
    const harness = await harnesses.start();
    const alice = await aliceWithDeck(harness);
    const token = harness.mintToken(alice, ["decks:read"]);
    expect(harness.actAs(alice).account.revokePersonalAccessToken(token.id).ok).toBe(true);

    await harness.request("/decks/deck-biology", { token: token.secret });

    expect(lastUsedAt(harness, alice, token.id)).toBeNull();
  });

  test("a disabled User's PATs return 401 and stay revoked after re-enabling", async () => {
    const harness = await harnesses.start();
    const admin = await aliceWithDeck(harness);
    const learner = await harness.seedUser();
    expect(
      harness.actAs(learner).collection.createDeck({ id: "deck-learner", name: "Art" }).ok,
    ).toBe(true);
    const token = harness.mintToken(learner, ["decks:read"]);
    expect((await harness.request("/decks/deck-learner", { token: token.secret })).status).toBe(
      200,
    );

    expect((await harness.actAs(admin).admin.setUserDisabled(learner, true)).ok).toBe(true);
    await expectUnauthorized(
      await harness.request("/decks/deck-learner", { token: token.secret }),
      token.secret,
    );
    expect(tokenStatus(harness, learner, token.id)).toBe("revoked");

    expect((await harness.actAs(admin).admin.setUserDisabled(learner, false)).ok).toBe(true);
    await expectUnauthorized(
      await harness.request("/decks/deck-learner", { token: token.secret }),
      token.secret,
    );
    expect(tokenStatus(harness, learner, token.id)).toBe("revoked");
  });

  test("a disabled User is rejected on the live status even if a PAT was not revoked", async () => {
    const harness = await harnesses.start();
    const alice = await aliceWithDeck(harness);
    const token = harness.mintToken(alice, ["decks:read"]);
    const conn = openDatabase({ dataDir: harness.dataDir });
    try {
      conn.sqlite.query("UPDATE user SET disabled_at = ? WHERE id = ?").run(Date.now(), alice);
    } finally {
      conn.close();
    }

    await expectUnauthorized(
      await harness.request("/decks/deck-biology", { token: token.secret }),
      token.secret,
    );
    expect(tokenStatus(harness, alice, token.id)).toBe("active");
  });
});

describe("public API authorization", () => {
  test("a scope for another resource does not grant decks:read", async () => {
    const harness = await harnesses.start();
    const alice = await aliceWithDeck(harness);
    const { secret } = harness.mintToken(alice, ["notes:write", "cards:delete", "media:read"]);

    const response = await harness.request("/decks/deck-biology", { token: secret });

    expect(response.status).toBe(403);
    expect(response.headers.get("content-type")).toBe("application/problem+json");
    expect(response.headers.get("www-authenticate")).toBe(
      'Bearer realm="openstudy", error="insufficient_scope", scope="decks:read"',
    );
    expect(await response.json()).toEqual({
      type: "urn:openstudy:problem:insufficient_scope",
      title: "Insufficient scope",
      status: 403,
      detail: "This personal access token lacks the required scope: decks:read.",
      code: "insufficient_scope",
      requiredScopes: ["decks:read"],
    });
  });

  test("a missing scope is reported before revealing whether the Deck exists", async () => {
    const harness = await harnesses.start();
    const alice = await aliceWithDeck(harness);
    const { secret } = harness.mintToken(alice, ["notes:read"]);

    const response = await harness.request("/decks/deck-missing", { token: secret });

    expect(response.status).toBe(403);
  });
});

describe("browser sessions and PATs stay separate", () => {
  test("a browser session cookie does not authenticate /api/v1", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser({
      email: "alice@example.com",
      password: "alice-password-123456",
    });
    expect(
      harness.actAs(alice).collection.createDeck({ id: "deck-biology", name: "Biology" }).ok,
    ).toBe(true);
    const cookie = await harness.signIn("alice@example.com", "alice-password-123456");
    expect(await harness.runtime.getActiveSession(new Headers({ cookie }))).not.toBeNull();

    const response = await harness.request("/decks/deck-biology", {
      headers: { cookie, origin: PUBLIC_API_TEST_ORIGIN },
    });

    await expectUnauthorized(response);
  });

  test("a PAT does not authenticate session, admin, or PAT management routes", async () => {
    const harness = await harnesses.start();
    registerGlobalInstanceRuntime(harness.runtime);
    const admin = await aliceWithDeck(harness);
    const { secret } = harness.mintToken(admin, ["decks:read"]);
    const headers = { authorization: `Bearer ${secret}`, origin: PUBLIC_API_TEST_ORIGIN };

    expect(await harness.runtime.getActiveSession(new Headers(headers))).toBeNull();
    const adminGate = await requireAdminApiRequest(
      new Request(`${PUBLIC_API_TEST_ORIGIN}/api/admin/users`, { headers }),
    );
    expect(adminGate.ok).toBe(false);
    if (!adminGate.ok) expect(adminGate.response.status).toBe(401);
    const management = await handleListPersonalAccessTokensRequest(
      new Request(`${PUBLIC_API_TEST_ORIGIN}/api/personal-access-tokens`, { headers }),
    );
    expect(management.status).toBe(401);
  });

  test("a PAT cannot mint a browser session", async () => {
    const harness = await harnesses.start();
    const alice = await aliceWithDeck(harness);
    const { secret } = harness.mintToken(alice, ["decks:read"]);

    const response = await harness.runtime.handleAuthRequest(
      new Request(`${PUBLIC_API_TEST_ORIGIN}/api/auth/get-session`, {
        headers: { authorization: `Bearer ${secret}`, origin: PUBLIC_API_TEST_ORIGIN },
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toBeNull();
    expect(response.headers.getSetCookie()).toEqual([]);
  });
});

describe("public API routing and failures", () => {
  test("an unknown /api/v1 path returns the shared 404 problem", async () => {
    const harness = await harnesses.start();
    const alice = await aliceWithDeck(harness);
    const { secret } = harness.mintToken(alice, ["decks:read"]);

    for (const path of ["/widgets", "/decks/deck-biology/extra", "/decks/"]) {
      const response = await harness.request(path, { token: secret });
      expect(response.status).toBe(404);
      expect(response.headers.get("content-type")).toBe("application/problem+json");
      expect(await response.json()).toMatchObject({ code: "not_found" });
    }
  });

  test("an unsupported method on a known path returns 405 with Allow", async () => {
    const harness = await harnesses.start();
    const alice = await aliceWithDeck(harness);
    const { secret } = harness.mintToken(alice, ["decks:read"]);

    // `/openapi.json` stays GET-only as resources gain write methods.
    const response = await harness.request("/openapi.json", {
      method: "PUT",
      token: secret,
      body: "{}",
    });

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET");
    expect(await response.json()).toMatchObject({ status: 405, code: "method_not_allowed" });
  });

  test("an unexpected failure returns a generic 500 without the raw error", async () => {
    const dir = tempDirs.create();
    const env = createValidLocalEnv(dir);
    const config = loadInstanceConfig(env);
    const runtime = createInstanceRuntime();
    runtime.bootstrap(env);
    const reported: unknown[] = [];
    const database = openDatabase({ dataDir: config.dataDir });
    const owner = "user-500";
    try {
      const now = Date.now();
      database.sqlite
        .query(
          "INSERT INTO user (id, name, email, email_verified, role, created_at, updated_at) VALUES (?, ?, ?, 0, 'user', ?, ?)",
        )
        .run(owner, "Owner", "owner@example.com", now, now);
      const minted = asUser(runtime, owner).account.createPersonalAccessToken({
        label: "Broken",
        scopes: ["decks:read"],
      });
      if (!minted.ok) throw new Error(minted.error);
      const api = createPublicApi({
        database,
        config,
        reportError: (error) => reported.push(error),
        operations: [
          {
            operationId: "explode",
            method: "GET",
            path: "/explode",
            requiredScopes: ["decks:read"],
            openapi: { summary: "Always fails", tags: ["Test"], responses: {} },
            handle() {
              throw new Error("SQLITE_CONSTRAINT: UNIQUE constraint failed: decks.secret_column");
            },
          },
        ],
      });

      const response = await api.handle(
        new Request(`${PUBLIC_API_TEST_ORIGIN}/api/v1/explode`, {
          headers: { authorization: `Bearer ${minted.secret}` },
        }),
      );

      expect(response.status).toBe(500);
      expect(response.headers.get("content-type")).toBe("application/problem+json");
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({
        type: "urn:openstudy:problem:internal_error",
        title: "Internal error",
        status: 500,
        detail: "The request could not be completed. Try again later.",
        code: "internal_error",
      });
      expect(text).not.toContain("SQLITE");
      expect(reported).toHaveLength(1);
    } finally {
      database.close();
      runtime.close();
    }
  });

  test("an Instance that is not ready answers with a 503 problem", async () => {
    const runtime = createInstanceRuntime();

    const response = await runtime.handlePublicApiRequest(
      new Request(`${PUBLIC_API_TEST_ORIGIN}/api/v1/decks/deck-biology`),
    );

    expect(response.status).toBe(503);
    expect(response.headers.get("content-type")).toBe("application/problem+json");
    expect(await response.json()).toMatchObject({ code: "service_unavailable" });
  });
});
