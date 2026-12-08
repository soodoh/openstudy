import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { DEFAULT_DECK_PRESET_CONFIG } from "@openstudy/domain";
import type { OpenApiDocument } from "./openapi-types";
import { createPublicApiHarnessTracker, type PublicApiHarness } from "./test-harness";

const harnesses = createPublicApiHarnessTracker("openstudy-public-api-create-deck-");

afterEach(() => {
  setSystemTime();
  harnesses.cleanup();
});

const CREATED_AT = "2026-03-04T05:06:07.000Z";

function overview(harness: PublicApiHarness, userId: string) {
  const result = harness.actAs(userId).collection.getCollectionOverview();
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

function createDeckWithService(
  harness: PublicApiHarness,
  userId: string,
  input: { id: string; name: string; parentDeckId?: string | null; presetId?: string },
): void {
  const result = harness.actAs(userId).collection.createDeck(input);
  if (!result.ok) throw new Error(result.error);
}

function createPreset(harness: PublicApiHarness, userId: string, id: string): void {
  const result = harness.actAs(userId).collection.createDeckPreset({
    id,
    name: id,
    config: DEFAULT_DECK_PRESET_CONFIG,
  });
  if (!result.ok) throw new Error(result.error);
}

function deckNames(harness: PublicApiHarness, userId: string): string[] {
  return overview(harness, userId)
    .decks.map((deck) => deck.name)
    .sort();
}

function postDeck(
  harness: PublicApiHarness,
  token: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return harness.request("/decks", {
    method: "POST",
    token,
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("POST /api/v1/decks", () => {
  test("creates a Deck and returns 201 with its projection, Location, and ETag", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeckWithService(harness, alice, { id: "deck-biology", name: "Biology" });
    const { secret } = harness.mintToken(alice, ["decks:write"]);
    setSystemTime(new Date(CREATED_AT));

    const response = await postDeck(harness, secret, {
      name: "  Cells  ",
      parentDeckId: "deck-biology",
    });

    expect(response.status).toBe(201);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toEqual({
      id: expect.any(String),
      name: "Cells",
      parentDeckId: "deck-biology",
      deckPresetId: overview(harness, alice).defaultPresetId,
      isDefault: false,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    });
    expect(response.headers.get("location")).toBe(`/api/v1/decks/${body.id}`);
    const etag = response.headers.get("etag");
    expect(etag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);

    setSystemTime();
    const read = await harness.request(`/decks/${body.id}`, { token: secret });
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual(body);
    expect(read.headers.get("etag")).toBe(etag);
  });

  test("an explicit Deck Preset is used; without one a subdeck inherits its parent's", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createPreset(harness, alice, "preset-language");
    createDeckWithService(harness, alice, {
      id: "deck-spanish",
      name: "Spanish",
      presetId: "preset-language",
    });
    const { secret } = harness.mintToken(alice, ["decks:write"]);

    const inherited = await postDeck(harness, secret, {
      name: "Verbs",
      parentDeckId: "deck-spanish",
    });
    const explicit = await postDeck(harness, secret, {
      name: "Physics",
      parentDeckId: null,
      deckPresetId: "preset-language",
    });

    expect(inherited.status).toBe(201);
    expect(await inherited.json()).toMatchObject({ deckPresetId: "preset-language" });
    expect(explicit.status).toBe(201);
    expect(await explicit.json()).toMatchObject({
      parentDeckId: null,
      deckPresetId: "preset-language",
    });
  });

  test.each([
    ["an empty name", { name: "   " }, "/name"],
    ["a name containing ::", { name: "Biology::Cells" }, "/name"],
    ["a name with a control character", { name: "Bio\u0007logy" }, "/name"],
    ["a missing name", {}, "/name"],
    ["a non-string parent", { name: "Cells", parentDeckId: 7 }, "/parentDeckId"],
    ["a read-only field", { name: "Cells", isDefault: true }, "/isDefault"],
    ["an unknown field", { name: "Cells", presetId: "x" }, "/presetId"],
  ])("%s is a 422 that changes nothing", async (_label, body, pointer) => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["decks:write"]);
    const before = deckNames(harness, alice);

    const response = await postDeck(harness, secret, body);

    expect(response.status).toBe(422);
    expect(response.headers.get("content-type")).toBe("application/problem+json");
    const problem = (await response.json()) as { code: string; errors: { pointer: string }[] };
    expect(problem.code).toBe("validation_failed");
    expect(problem.errors.map((error) => error.pointer)).toContain(pointer);
    expect(deckNames(harness, alice)).toEqual(before);
  });

  test.each([
    ["not JSON", "{name:"],
    ["a JSON array", "[]"],
    ["empty", ""],
  ])("a body that is %s is a 422", async (_label, body) => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["decks:write"]);

    const response = await postDeck(harness, secret, body);

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      code: "validation_failed",
      errors: [{ pointer: "", detail: "The request body must be a JSON object." }],
    });
  });

  test("a body over the configured limit is a 413", async () => {
    const harness = await harnesses.start({ OPENSTUDY_MAX_API_BODY_BYTES: "1024" });
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["decks:write"]);
    const longName = "x".repeat(1100);

    const response = await postDeck(harness, secret, { name: longName });

    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ code: "payload_too_large" });
    expect(deckNames(harness, alice)).not.toContain(longName);
  });

  test("a missing, other User's, trashed, or Filtered parent and a missing or other User's Deck Preset are identical 422s", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const bob = await harness.seedUser();
    createDeckWithService(harness, alice, { id: "deck-biology", name: "Biology" });
    createDeckWithService(harness, alice, { id: "deck-old", name: "Old" });
    expect(harness.actAs(alice).collection.trashDeck({ deckId: "deck-old" }).ok).toBe(true);
    const filtered = harness.actAs(alice).collection.createFilteredDeck({
      id: "filtered-alice",
      name: "Cram",
      filters: [{ search: "deck:Biology", limit: 10, order: "order_added" }],
      reschedule: false,
    });
    expect(filtered.ok).toBe(true);
    createDeckWithService(harness, bob, { id: "deck-bob", name: "Chemistry" });
    createPreset(harness, bob, "preset-bob");
    const { secret } = harness.mintToken(alice, ["decks:write"]);
    const before = deckNames(harness, alice);

    const send = async (requests: unknown[]) =>
      Promise.all(
        requests.map(async (body) => {
          const response = await postDeck(harness, secret, body);
          return { status: response.status, body: await response.text() };
        }),
      );
    const parents = await send(
      ["deck-missing", "deck-bob", "deck-old", "filtered-alice"].map((parentDeckId) => ({
        name: "Cells",
        parentDeckId,
      })),
    );
    const presets = await send(
      ["preset-missing", "preset-bob"].map((deckPresetId) => ({ name: "Cells", deckPresetId })),
    );

    for (const group of [parents, presets]) {
      const [first, ...rest] = group;
      expect(first?.status).toBe(422);
      for (const other of rest) expect(other).toEqual(first as typeof other);
    }
    expect(JSON.parse(parents[0]?.body ?? "{}")).toMatchObject({
      code: "validation_failed",
      errors: [
        {
          pointer: "/parentDeckId",
          detail: "No active regular Deck with this ID exists in this Collection.",
        },
      ],
    });
    expect(JSON.parse(presets[0]?.body ?? "{}")).toMatchObject({
      code: "validation_failed",
      errors: [{ pointer: "/deckPresetId" }],
    });
    for (const result of [...parents, ...presets]) {
      expect(result.body).not.toContain("bob");
      expect(result.body).not.toContain("Chemistry");
    }
    expect(deckNames(harness, alice)).toEqual(before);
  });

  describe("with an Idempotency-Key", () => {
    async function snapshot(response: Response) {
      return {
        status: response.status,
        location: response.headers.get("location"),
        etag: response.headers.get("etag"),
        body: await response.json(),
      };
    }

    test("a retry of the same request replays the original 201 and creates one Deck", async () => {
      const harness = await harnesses.start();
      const alice = await harness.seedUser();
      const { secret } = harness.mintToken(alice, ["decks:write"]);
      const key = { "idempotency-key": "create-cells-1" };

      const first = await postDeck(harness, secret, { name: "Cells", parentDeckId: null }, key);
      const retry = await postDeck(
        harness,
        secret,
        '{ "parentDeckId": null, "name": "Cells" }',
        key,
      );

      const original = await snapshot(first);
      expect(original.status).toBe(201);
      expect(first.headers.get("idempotent-replayed")).toBeNull();
      expect(await snapshot(retry)).toEqual(original);
      expect(retry.headers.get("idempotent-replayed")).toBe("true");
      expect(retry.headers.get("cache-control")).toBe("no-store");
      expect(deckNames(harness, alice).filter((name) => name === "Cells")).toHaveLength(1);
    });

    test("reusing a key with a different request is a 409 that creates nothing", async () => {
      const harness = await harnesses.start();
      const alice = await harness.seedUser();
      const { secret } = harness.mintToken(alice, ["decks:write"]);
      const key = { "idempotency-key": "create-1" };
      expect((await postDeck(harness, secret, { name: "Cells" }, key)).status).toBe(201);

      const response = await postDeck(harness, secret, { name: "Tissues" }, key);

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: "idempotency_key_reused" });
      expect(deckNames(harness, alice)).not.toContain("Tissues");
    });

    test("the same key from another PAT is independent", async () => {
      const harness = await harnesses.start();
      const alice = await harness.seedUser();
      const first = harness.mintToken(alice, ["decks:write"]);
      const second = harness.mintToken(alice, ["decks:write"]);
      const key = { "idempotency-key": "shared-key" };

      const a = await snapshot(await postDeck(harness, first.secret, { name: "Cells" }, key));
      const b = await snapshot(await postDeck(harness, second.secret, { name: "Cells" }, key));

      expect([a.status, b.status]).toEqual([201, 201]);
      expect(b.body.id).not.toBe(a.body.id);
      expect(deckNames(harness, alice).filter((name) => name === "Cells")).toHaveLength(2);
    });

    test("a key older than 24 hours no longer replays", async () => {
      const harness = await harnesses.start();
      const alice = await harness.seedUser();
      const { secret } = harness.mintToken(alice, ["decks:write"]);
      const key = { "idempotency-key": "daily" };
      const start = Date.now();
      setSystemTime(new Date(start));
      const first = await snapshot(await postDeck(harness, secret, { name: "Cells" }, key));

      setSystemTime(new Date(start + 24 * 60 * 60 * 1000 - 1));
      const withinWindow = await snapshot(await postDeck(harness, secret, { name: "Cells" }, key));
      setSystemTime(new Date(start + 24 * 60 * 60 * 1000));
      const afterWindow = await snapshot(await postDeck(harness, secret, { name: "Cells" }, key));

      expect(withinWindow).toEqual(first);
      expect(afterWindow.status).toBe(201);
      expect(afterWindow.body.id).not.toBe(first.body.id);
      expect(deckNames(harness, alice).filter((name) => name === "Cells")).toHaveLength(2);
    });

    test("concurrent requests with one key create at most one Deck", async () => {
      const harness = await harnesses.start();
      const alice = await harness.seedUser();
      const { secret } = harness.mintToken(alice, ["decks:write"]);
      const key = { "idempotency-key": "race" };

      const responses = await Promise.all(
        Array.from({ length: 6 }, () => postDeck(harness, secret, { name: "Cells" }, key)),
      );

      const results = await Promise.all(
        responses.map(async (response) => ({
          status: response.status,
          body: (await response.json()) as { id?: string; code?: string },
        })),
      );
      const created = results.filter((result) => result.status === 201);
      expect(created.length).toBeGreaterThanOrEqual(1);
      expect(new Set(created.map((result) => result.body.id)).size).toBe(1);
      for (const result of results.filter((candidate) => candidate.status !== 201)) {
        expect(result).toMatchObject({
          status: 409,
          body: { code: "idempotency_key_in_progress" },
        });
      }
      expect(deckNames(harness, alice).filter((name) => name === "Cells")).toHaveLength(1);
    });

    test("a revoked PAT retrying a recorded key gets 401, not the replay", async () => {
      const harness = await harnesses.start();
      const alice = await harness.seedUser();
      const token = harness.mintToken(alice, ["decks:write"]);
      const key = { "idempotency-key": "before-revoke" };
      expect((await postDeck(harness, token.secret, { name: "Cells" }, key)).status).toBe(201);
      expect(harness.actAs(alice).account.revokePersonalAccessToken(token.id).ok).toBe(true);

      const response = await postDeck(harness, token.secret, { name: "Cells" }, key);

      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ code: "unauthorized" });
    });

    test("a PAT that lost decks:write cannot replay; scopes are checked first", async () => {
      const harness = await harnesses.start();
      const alice = await harness.seedUser();
      const reader = harness.mintToken(alice, ["decks:read"]);

      const response = await postDeck(
        harness,
        reader.secret,
        { name: "Cells" },
        { "idempotency-key": "k" },
      );

      expect(response.status).toBe(403);
    });

    test("a request that fails validation does not use up its key", async () => {
      const harness = await harnesses.start();
      const alice = await harness.seedUser();
      const { secret } = harness.mintToken(alice, ["decks:write"]);
      const key = { "idempotency-key": "fix-and-retry" };

      const failed = await postDeck(harness, secret, { name: "Cells", parentDeckId: "nope" }, key);
      const fixed = await postDeck(harness, secret, { name: "Cells" }, key);

      expect(failed.status).toBe(422);
      expect(fixed.status).toBe(201);
    });

    test.each([
      ["empty", ""],
      ["too long", "k".repeat(256)],
      ["not visible ASCII", "clé"],
    ])("an Idempotency-Key that is %s is a 422", async (_label, value) => {
      const harness = await harnesses.start();
      const alice = await harness.seedUser();
      const { secret } = harness.mintToken(alice, ["decks:write"]);

      const response = await postDeck(
        harness,
        secret,
        { name: "Cells" },
        { "idempotency-key": value },
      );

      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        code: "validation_failed",
        errors: [{ parameter: "Idempotency-Key" }],
      });
      expect(deckNames(harness, alice)).not.toContain("Cells");
    });
  });

  test("requires decks:write", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["decks:read", "decks:delete"]);

    const response = await postDeck(harness, secret, { name: "Cells" });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: "insufficient_scope",
      requiredScopes: ["decks:write"],
    });
    expect(deckNames(harness, alice)).not.toContain("Cells");
  });
});

describe("POST /api/v1/decks in the OpenAPI document", () => {
  test("documents the body, scope, 201 headers, errors, and the idempotency window and concurrency", async () => {
    const harness = await harnesses.start();
    const response = await harness.request("/openapi.json");
    const document = (await response.json()) as OpenApiDocument;
    const operation = document.paths["/decks"]?.post;
    const responseFor = (status: string) => {
      const documented = operation?.responses[status];
      return documented && !("$ref" in documented) ? documented : undefined;
    };
    const problemCodes = (status: string) =>
      Object.values(responseFor(status)?.content?.["application/problem+json"]?.examples ?? {}).map(
        (example) => (example.value as { code: string }).code,
      );
    const keyParameter = operation?.parameters?.find(
      (parameter) => parameter.name === "Idempotency-Key",
    );

    expect(operation?.operationId).toBe("createDeck");
    expect(operation?.["x-required-scopes"]).toEqual(["decks:write"]);
    expect(operation?.requestBody?.content["application/json"]?.schema).toEqual({
      $ref: "#/components/schemas/DeckCreate",
    });
    expect(Object.keys(responseFor("201")?.headers ?? {})).toEqual(
      expect.arrayContaining(["ETag", "Location", "Idempotent-Replayed"]),
    );
    expect(problemCodes("409").sort()).toEqual([
      "idempotency_key_in_progress",
      "idempotency_key_reused",
    ]);
    expect(problemCodes("413")).toEqual(["payload_too_large"]);
    expect(problemCodes("422")).toContain("validation_failed");
    expect(keyParameter).toMatchObject({ in: "header", required: false });
    expect(keyParameter?.description).toContain("24 hours");
    expect(keyParameter?.description).toContain("concurrent request with the same key");
  });
});
