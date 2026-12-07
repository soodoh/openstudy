import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase, user as userTable } from "@openstudy/db";
import { hashPassword } from "better-auth/crypto";
import {
  handleCreatePersonalAccessTokenRequest,
  handleListPersonalAccessTokensRequest,
  handleRevokePersonalAccessTokenRequest,
} from "./route-helpers";
import { createInstanceRuntime, type InstanceRuntime } from "./runtime";
import {
  type InstanceRuntimeHandle,
  type PersonalAccessTokenSummary,
  registerGlobalInstanceRuntime,
} from "./runtime-registry";
import { createTempDirTracker, createValidLocalEnv } from "./test-helpers";

const ORIGIN = "https://study.example.com";
const DAY_MS = 24 * 60 * 60 * 1000;
const GLOBAL_RUNTIME_KEY = Symbol.for("openstudy.instanceRuntime");

const tempDirs = createTempDirTracker("openstudy-pat-test-");
const runtimes: InstanceRuntime[] = [];
const previousRuntime = (globalThis as Record<symbol, InstanceRuntimeHandle | undefined>)[
  GLOBAL_RUNTIME_KEY
];

afterEach(() => {
  setSystemTime();
  (globalThis as Record<symbol, InstanceRuntimeHandle | undefined>)[GLOBAL_RUNTIME_KEY] =
    previousRuntime;
  for (const runtime of runtimes.splice(0)) runtime.close();
  tempDirs.cleanup();
});

interface Harness {
  readonly dataDir: string;
  readonly alice: string;
  readonly bob: string;
}

async function seedUser(dataDir: string, email: string, password: string): Promise<void> {
  const id = crypto.randomUUID();
  const passwordHash = await hashPassword(password);
  const conn = openDatabase({ dataDir });
  try {
    const now = new Date();
    conn.db
      .insert(userTable)
      .values({
        id,
        name: email,
        email,
        emailVerified: false,
        role: "user",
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

async function startHarness(): Promise<Harness> {
  const dir = tempDirs.create();
  const runtime = createInstanceRuntime();
  runtimes.push(runtime);
  runtime.bootstrap(createValidLocalEnv(dir));
  registerGlobalInstanceRuntime(runtime);
  const dataDir = join(dir, "data");
  await seedUser(dataDir, "alice@example.com", "alice-password-123456");
  await seedUser(dataDir, "bob@example.com", "bob-password-1234567");
  return {
    dataDir,
    alice: await signIn(runtime, "alice@example.com", "alice-password-123456"),
    bob: await signIn(runtime, "bob@example.com", "bob-password-1234567"),
  };
}

function createRequest(
  cookie: string,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): Request {
  return new Request(`${ORIGIN}/api/personal-access-tokens`, {
    method: "POST",
    headers: { cookie, origin: ORIGIN, "content-type": "application/json", ...extraHeaders },
    body: JSON.stringify(body),
  });
}

function listRequest(cookie: string, extraHeaders: Record<string, string> = {}): Request {
  return new Request(`${ORIGIN}/api/personal-access-tokens`, {
    headers: { cookie, ...extraHeaders },
  });
}

function revokeRequest(cookie: string, extraHeaders: Record<string, string> = {}): Request {
  return new Request(`${ORIGIN}/api/personal-access-tokens/token/revoke`, {
    method: "POST",
    headers: { cookie, origin: ORIGIN, ...extraHeaders },
  });
}

interface CreatedToken {
  readonly token: PersonalAccessTokenSummary;
  readonly secret: string;
}

async function createToken(cookie: string, body: unknown): Promise<CreatedToken> {
  const response = await handleCreatePersonalAccessTokenRequest(createRequest(cookie, body));
  expect(response.status).toBe(201);
  return (await response.json()) as CreatedToken;
}

async function listTokens(cookie: string): Promise<PersonalAccessTokenSummary[]> {
  const response = await handleListPersonalAccessTokensRequest(listRequest(cookie));
  expect(response.status).toBe(200);
  return ((await response.json()) as { tokens: PersonalAccessTokenSummary[] }).tokens;
}

function readDatabaseFiles(dataDir: string): string {
  return readdirSync(dataDir)
    .filter((name) => name.startsWith("openstudy.db"))
    .map((name) => readFileSync(join(dataDir, name)).toString("latin1"))
    .join("\n");
}

describe("PAT management", () => {
  test("creating a PAT returns a high-entropy secret once and persists only its verifier", async () => {
    const { alice, dataDir } = await startHarness();
    const before = Date.now();

    const created = await createToken(alice, {
      label: "Sync script",
      scopes: ["notes:write", "decks:read"],
    });

    expect(created.secret).toMatch(/^osp_[A-Za-z0-9_-]{43}$/);
    expect(created.token.label).toBe("Sync script");
    expect(created.token.scopes).toEqual(["decks:read", "notes:write"]);
    expect(created.token.status).toBe("active");
    expect(created.token.lastUsedAt).toBeNull();
    expect(created.token.revokedAt).toBeNull();
    const expiresInMs = Date.parse(created.token.expiresAt) - Date.parse(created.token.createdAt);
    expect(expiresInMs).toBe(90 * DAY_MS);
    expect(Date.parse(created.token.createdAt)).toBeGreaterThanOrEqual(before);
    expect(JSON.stringify(created.token)).not.toContain(created.secret);

    const second = await createToken(alice, { label: "Other", scopes: ["cards:read"] });
    expect(second.secret).not.toBe(created.secret);

    // The listing never re-reveals a secret.
    const listed = await listTokens(alice);
    expect(JSON.stringify(listed)).not.toContain(created.secret);
    expect(JSON.stringify(listed)).not.toContain(created.secret.slice(4));

    // The plaintext secret never reaches the database files (including the WAL).
    const persisted = readDatabaseFiles(dataDir);
    expect(persisted).toContain(created.token.id);
    expect(persisted).not.toContain(created.secret);
    expect(persisted).not.toContain(created.secret.slice(4));
  });

  test("creation requires a label, at least one supported scope, and an expiry of at most 365 days", async () => {
    const { alice } = await startHarness();
    const cases: ReadonlyArray<readonly [unknown, string]> = [
      [{ scopes: ["decks:read"] }, "Label must be between 1 and 100 characters."],
      [{ label: "   ", scopes: ["decks:read"] }, "Label must be between 1 and 100 characters."],
      [
        { label: "x".repeat(101), scopes: ["decks:read"] },
        "Label must be between 1 and 100 characters.",
      ],
      [{ label: "No scopes", scopes: [] }, "Select at least one scope."],
      [{ label: "No scopes" }, "Scopes must be an array of strings."],
      [{ label: "Wildcard", scopes: ["notes:*"] }, "Unsupported scope: notes:*."],
      [
        { label: "Read-only", scopes: ["note-types:write"] },
        "Unsupported scope: note-types:write.",
      ],
      [
        { label: "Too long", scopes: ["decks:read"], expiresInDays: 366 },
        "Expiry must be a whole number of days between 1 and 365.",
      ],
      [
        { label: "Never", scopes: ["decks:read"], expiresInDays: null },
        "Expiry must be a whole number of days between 1 and 365.",
      ],
      [
        { label: "Zero", scopes: ["decks:read"], expiresInDays: 0 },
        "Expiry must be a whole number of days between 1 and 365.",
      ],
    ];
    for (const [body, error] of cases) {
      const response = await handleCreatePersonalAccessTokenRequest(createRequest(alice, body));
      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({ error });
    }
    expect(await listTokens(alice)).toEqual([]);

    const longest = await createToken(alice, {
      label: "  Yearly  ",
      scopes: ["media:delete"],
      expiresInDays: 365,
    });
    expect(longest.token.label).toBe("Yearly");
    expect(Date.parse(longest.token.expiresAt) - Date.parse(longest.token.createdAt)).toBe(
      365 * DAY_MS,
    );
  });

  test("the list shows only the caller's PATs, newest first, with active, expired, and revoked state", async () => {
    const { alice, bob } = await startHarness();
    const start = Date.now();
    setSystemTime(new Date(start));
    const shortLived = await createToken(alice, {
      label: "Short",
      scopes: ["decks:read"],
      expiresInDays: 1,
    });
    setSystemTime(new Date(start + 1000));
    const revoked = await createToken(alice, { label: "Old", scopes: ["notes:read"] });
    setSystemTime(new Date(start + 2000));
    const kept = await createToken(alice, { label: "Kept", scopes: ["cards:write"] });
    await createToken(bob, { label: "Bob's", scopes: ["media:read"] });

    const revokeResponse = await handleRevokePersonalAccessTokenRequest(
      revokeRequest(alice),
      revoked.token.id,
    );
    expect(revokeResponse.status).toBe(200);

    setSystemTime(new Date(start + 2 * DAY_MS));
    const listed = await listTokens(alice);
    expect(listed.map((token) => [token.label, token.status])).toEqual([
      ["Kept", "active"],
      ["Old", "revoked"],
      ["Short", "expired"],
    ]);
    expect(listed[0]).toEqual({
      id: kept.token.id,
      label: "Kept",
      scopes: ["cards:write"],
      status: "active",
      createdAt: kept.token.createdAt,
      expiresAt: kept.token.expiresAt,
      lastUsedAt: null,
      revokedAt: null,
    });
    expect(listed.map((token) => token.id)).not.toContain(undefined);
    expect(listed[2]?.id).toBe(shortLived.token.id);

    expect((await listTokens(bob)).map((token) => token.label)).toEqual(["Bob's"]);
  });

  test("revoking is immediate and permanent, and another User's PAT is indistinguishable from a missing one", async () => {
    const { alice, bob } = await startHarness();
    const created = await createToken(alice, { label: "CI", scopes: ["decks:write"] });

    for (const tokenId of [created.token.id, "missing-token-id"]) {
      const response = await handleRevokePersonalAccessTokenRequest(revokeRequest(bob), tokenId);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "Personal access token not found." });
    }
    expect((await listTokens(alice))[0]?.status).toBe("active");

    const revoked = await handleRevokePersonalAccessTokenRequest(
      revokeRequest(alice),
      created.token.id,
    );
    expect(revoked.status).toBe(200);
    const { token } = (await revoked.json()) as { token: PersonalAccessTokenSummary };
    expect(token.status).toBe("revoked");
    expect(token.revokedAt).not.toBeNull();

    // Revoking again keeps the original revocation; nothing can un-revoke it.
    const again = await handleRevokePersonalAccessTokenRequest(
      revokeRequest(alice),
      created.token.id,
    );
    expect(((await again.json()) as { token: PersonalAccessTokenSummary }).token.revokedAt).toBe(
      token.revokedAt,
    );
    expect((await listTokens(alice))[0]?.status).toBe("revoked");
  });

  test("management requires an active browser session and rejects Bearer credentials", async () => {
    const { alice } = await startHarness();
    const { secret, token } = await createToken(alice, { label: "Bearer", scopes: ["decks:read"] });
    const bearer = { authorization: `Bearer ${secret}` };

    const attempts = [
      () => handleListPersonalAccessTokensRequest(listRequest("", bearer)),
      () => handleListPersonalAccessTokensRequest(listRequest(alice, bearer)),
      () =>
        handleCreatePersonalAccessTokenRequest(
          createRequest("", { label: "Minted", scopes: ["decks:read"] }, bearer),
        ),
      () =>
        handleCreatePersonalAccessTokenRequest(
          createRequest(alice, { label: "Minted", scopes: ["decks:read"] }, bearer),
        ),
      () => handleRevokePersonalAccessTokenRequest(revokeRequest("", bearer), token.id),
      () => handleRevokePersonalAccessTokenRequest(revokeRequest(alice, bearer), token.id),
      () => handleListPersonalAccessTokensRequest(listRequest("")),
      () =>
        handleCreatePersonalAccessTokenRequest(
          createRequest("", { label: "Anon", scopes: ["decks:read"] }),
        ),
      () => handleRevokePersonalAccessTokenRequest(revokeRequest(""), token.id),
    ];
    for (const attempt of attempts) {
      const response = await attempt();
      expect(response.status).toBe(401);
      expect(await response.text()).not.toContain(secret);
    }

    const crossOrigin = await handleCreatePersonalAccessTokenRequest(
      createRequest(
        alice,
        { label: "CSRF", scopes: ["decks:read"] },
        {
          origin: "https://evil.example.com",
        },
      ),
    );
    expect(crossOrigin.status).toBe(403);

    const listed = await listTokens(alice);
    expect(listed.map((entry) => [entry.label, entry.status])).toEqual([["Bearer", "active"]]);
  });
});
