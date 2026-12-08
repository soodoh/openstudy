import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { handleListPersonalAccessTokensRequest } from "../route-helpers";
import { type InstanceRuntimeHandle, registerGlobalInstanceRuntime } from "../runtime-registry";
import {
  createPublicApiHarnessTracker,
  PUBLIC_API_TEST_ORIGIN,
  type PublicApiHarness,
} from "./test-harness";

const GLOBAL_RUNTIME_KEY = Symbol.for("openstudy.instanceRuntime");
const globals = globalThis as Record<symbol, InstanceRuntimeHandle | undefined>;
const previousRuntime = globals[GLOBAL_RUNTIME_KEY];

const harnesses = createPublicApiHarnessTracker("openstudy-public-api-rate-limit-");

afterEach(() => {
  setSystemTime();
  globals[GLOBAL_RUNTIME_KEY] = previousRuntime;
  harnesses.cleanup();
});

const T0 = Date.parse("2026-12-07T12:00:00.000Z");

function at(ms: number): void {
  setSystemTime(new Date(T0 + ms));
}

async function userWithDeck(harness: PublicApiHarness, deckId: string): Promise<string> {
  const userId = await harness.seedUser();
  expect(harness.actAs(userId).collection.createDeck({ id: deckId, name: deckId }).ok).toBe(true);
  return userId;
}

async function getDeckStatuses(
  harness: PublicApiHarness,
  deckId: string,
  tokens: readonly string[],
  count: number,
): Promise<number[]> {
  const statuses: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const token = tokens[index % tokens.length] as string;
    const response = await harness.request(`/decks/${deckId}`, { token });
    statuses.push(response.status);
  }
  return statuses;
}

async function expectRateLimited(response: Response, retryAfterSeconds: number): Promise<void> {
  expect(response.status).toBe(429);
  expect(response.headers.get("content-type")).toBe("application/problem+json");
  expect(response.headers.get("retry-after")).toBe(String(retryAfterSeconds));
  const body = (await response.json()) as Record<string, unknown>;
  expect(body.code).toBe("rate_limited");
  expect(body.status).toBe(429);
}

describe("per-User request limit", () => {
  test("the 121st request in a minute across two PATs of one User is 429 with Retry-After; another User is unaffected", async () => {
    at(0);
    const harness = await harnesses.start();
    const alice = await userWithDeck(harness, "deck-alice");
    const bob = await userWithDeck(harness, "deck-bob");
    const aliceTokens = [
      harness.mintToken(alice, ["decks:read"]).secret,
      harness.mintToken(alice, ["decks:write"]).secret,
    ];
    const bobToken = harness.mintToken(bob, ["decks:read"]).secret;

    expect(await getDeckStatuses(harness, "deck-alice", aliceTokens, 60)).toEqual(
      Array(60).fill(200),
    );
    at(25_400);
    expect(await getDeckStatuses(harness, "deck-alice", aliceTokens, 60)).toEqual(
      Array(60).fill(200),
    );

    for (const token of aliceTokens) {
      await expectRateLimited(await harness.request("/decks/deck-alice", { token }), 35);
    }
    expect((await harness.request("/decks/deck-bob", { token: bobToken })).status).toBe(200);

    at(59_999);
    await expectRateLimited(
      await harness.request("/decks/deck-alice", { token: aliceTokens[0] }),
      1,
    );

    // The first 60 requests leave the window; the throttled ones never counted.
    at(60_000);
    expect(await getDeckStatuses(harness, "deck-alice", aliceTokens, 60)).toEqual(
      Array(60).fill(200),
    );
    await expectRateLimited(
      await harness.request("/decks/deck-alice", { token: aliceTokens[1] }),
      26,
    );
  });
});

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);

function upload(harness: PublicApiHarness, token: string): Promise<Response> {
  const form = new FormData();
  form.append("file", new File([PNG_BYTES], "cell.png", { type: "image/png" }));
  return harness.request("/media", { method: "POST", token, body: form });
}

describe("per-User upload sublimit", () => {
  test("the 11th upload in a minute is 429 while other requests still succeed within the overall limit", async () => {
    at(0);
    const harness = await harnesses.start();
    const alice = await userWithDeck(harness, "deck-alice");
    const uploader = harness.mintToken(alice, ["media:write"]).secret;
    const reader = harness.mintToken(alice, ["decks:read"]).secret;

    for (let index = 0; index < 10; index += 1) {
      at(index * 1_000);
      expect((await upload(harness, uploader)).status).toBe(201);
    }
    at(20_000);
    const throttled = await upload(harness, uploader);
    await expectRateLimited(throttled.clone(), 40);
    expect(((await throttled.json()) as { detail: string }).detail).toContain(
      "Media Asset uploads",
    );

    expect(await getDeckStatuses(harness, "deck-alice", [reader], 20)).toEqual(Array(20).fill(200));

    at(60_000);
    expect((await upload(harness, uploader)).status).toBe(201);
    await expectRateLimited(await upload(harness, uploader), 1);
  });

  test("uploads also count toward the overall request limit", async () => {
    at(0);
    const harness = await harnesses.start({ OPENSTUDY_API_RATE_LIMIT_PER_MIN: "5" });
    const alice = await userWithDeck(harness, "deck-alice");
    const token = harness.mintToken(alice, ["media:write", "decks:read"]).secret;

    for (let index = 0; index < 3; index += 1) {
      expect((await upload(harness, token)).status).toBe(201);
    }
    expect(await getDeckStatuses(harness, "deck-alice", [token], 2)).toEqual([200, 200]);
    await expectRateLimited(await upload(harness, token), 60);
    await expectRateLimited(await harness.request("/decks/deck-alice", { token }), 60);
  });
});

describe("operator configuration", () => {
  test("both limits come from the Instance config", async () => {
    at(0);
    const harness = await harnesses.start({
      OPENSTUDY_API_RATE_LIMIT_PER_MIN: "4",
      OPENSTUDY_API_UPLOAD_RATE_LIMIT_PER_MIN: "2",
    });
    const alice = await userWithDeck(harness, "deck-alice");
    const token = harness.mintToken(alice, ["media:write", "decks:read"]).secret;

    expect((await upload(harness, token)).status).toBe(201);
    expect((await upload(harness, token)).status).toBe(201);
    await expectRateLimited(await upload(harness, token), 60);
    expect(await getDeckStatuses(harness, "deck-alice", [token], 2)).toEqual([200, 200]);
    await expectRateLimited(await harness.request("/decks/deck-alice", { token }), 60);
  });
});

describe("what the limiter counts", () => {
  test("requests with invalid credentials never spend a User's budget", async () => {
    at(0);
    const harness = await harnesses.start({ OPENSTUDY_API_RATE_LIMIT_PER_MIN: "3" });
    const alice = await userWithDeck(harness, "deck-alice");
    const revoked = harness.mintToken(alice, ["decks:read"]);
    expect(harness.actAs(alice).account.revokePersonalAccessToken(revoked.id).ok).toBe(true);
    const expired = harness.mintToken(alice, ["decks:read"], { expiresInDays: 1 });
    const token = harness.mintToken(alice, ["decks:read"]).secret;

    at(2 * 24 * 60 * 60 * 1000);
    for (const secret of [revoked.secret, expired.secret, `osp_${"A".repeat(43)}`, "nope"]) {
      for (let index = 0; index < 5; index += 1) {
        const response = await harness.request("/decks/deck-alice", { token: secret });
        expect(response.status).toBe(401);
      }
    }
    for (let index = 0; index < 5; index += 1) {
      expect((await harness.request("/decks/deck-alice")).status).toBe(401);
    }

    expect(await getDeckStatuses(harness, "deck-alice", [token], 3)).toEqual([200, 200, 200]);
    await expectRateLimited(await harness.request("/decks/deck-alice", { token }), 60);
  });

  test("the unauthenticated OpenAPI document is not throttled", async () => {
    at(0);
    const harness = await harnesses.start({ OPENSTUDY_API_RATE_LIMIT_PER_MIN: "1" });
    for (let index = 0; index < 5; index += 1) {
      expect((await harness.request("/openapi.json")).status).toBe(200);
    }
  });

  test("session-authenticated web routes are not throttled by the API limiter", async () => {
    at(0);
    const harness = await harnesses.start({ OPENSTUDY_API_RATE_LIMIT_PER_MIN: "2" });
    registerGlobalInstanceRuntime(harness.runtime);
    const alice = await harness.seedUser({
      email: "alice@example.com",
      password: "alice-password-123456",
    });
    expect(harness.actAs(alice).collection.createDeck({ id: "deck-alice", name: "Alice" }).ok).toBe(
      true,
    );
    const token = harness.mintToken(alice, ["decks:read"]).secret;
    expect(await getDeckStatuses(harness, "deck-alice", [token], 2)).toEqual([200, 200]);
    await expectRateLimited(await harness.request("/decks/deck-alice", { token }), 60);

    const cookie = await harness.signIn("alice@example.com", "alice-password-123456");
    for (let index = 0; index < 5; index += 1) {
      const response = await handleListPersonalAccessTokensRequest(
        new Request(`${PUBLIC_API_TEST_ORIGIN}/api/personal-access-tokens`, {
          headers: { cookie },
        }),
      );
      expect(response.status).toBe(200);
    }
    await expectRateLimited(await harness.request("/decks/deck-alice", { token }), 60);
  });
});
