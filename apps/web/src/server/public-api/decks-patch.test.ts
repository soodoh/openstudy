import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { DEFAULT_DECK_PRESET_CONFIG } from "@openstudy/domain";
import { createPublicApiHarnessTracker, type PublicApiHarness } from "./test-harness";

const harnesses = createPublicApiHarnessTracker("openstudy-public-api-deck-patch-");

afterEach(() => {
  setSystemTime();
  harnesses.cleanup();
});

const CREATED_AT = "2026-03-04T05:06:07.000Z";
const PATCHED_AT = "2026-03-05T08:09:10.000Z";

function createDeckPreset(harness: PublicApiHarness, userId: string, id: string): void {
  const result = harness.actAs(userId).collection.createDeckPreset({
    id,
    name: id,
    config: DEFAULT_DECK_PRESET_CONFIG,
  });
  if (!result.ok) throw new Error(result.error);
}

function createDeck(
  harness: PublicApiHarness,
  userId: string,
  input: { id: string; name: string; parentDeckId?: string | null },
): void {
  const result = harness.actAs(userId).collection.createDeck(input);
  if (!result.ok) throw new Error(result.error);
}

async function readDeck(
  harness: PublicApiHarness,
  secret: string,
  deckId: string,
): Promise<{ readonly etag: string; readonly body: Record<string, unknown> }> {
  const response = await harness.request(`/decks/${deckId}`, { token: secret });
  expect(response.status).toBe(200);
  return {
    etag: response.headers.get("etag") ?? "",
    body: (await response.json()) as Record<string, unknown>,
  };
}

function patchDeck(
  harness: PublicApiHarness,
  secret: string,
  deckId: string,
  body: unknown,
  ifMatch?: string,
): Promise<Response> {
  return harness.request(`/decks/${deckId}`, {
    method: "PATCH",
    token: secret,
    headers: {
      "content-type": "application/json",
      ...(ifMatch === undefined ? {} : { "if-match": ifMatch }),
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("PATCH /api/v1/decks/{id}", () => {
  test("a matching If-Match renames the Deck and returns the updated projection with a new ETag", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    setSystemTime(new Date(CREATED_AT));
    createDeck(harness, alice, { id: "deck-biology", name: "Biology" });
    createDeck(harness, alice, { id: "deck-cells", name: "Cells", parentDeckId: "deck-biology" });
    setSystemTime();
    const { secret } = harness.mintToken(alice, ["decks:write"]);
    const before = await readDeck(harness, secret, "deck-cells");

    setSystemTime(new Date(PATCHED_AT));
    const response = await patchDeck(
      harness,
      secret,
      "deck-cells",
      { name: "Organelles" },
      before.etag,
    );
    setSystemTime();

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({
      ...before.body,
      name: "Organelles",
      updatedAt: PATCHED_AT,
    });
    const etag = response.headers.get("etag");
    expect(etag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
    expect(etag).not.toBe(before.etag);
    const after = await readDeck(harness, secret, "deck-cells");
    expect(after).toEqual({ etag: etag ?? "", body });
  });

  test("a missing If-Match is 428, and If-Match: * is refused the same way", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, { id: "deck-biology", name: "Biology" });
    const { secret } = harness.mintToken(alice, ["decks:write"]);
    const before = await readDeck(harness, secret, "deck-biology");

    for (const ifMatch of [undefined, "*", " "]) {
      const response = await patchDeck(
        harness,
        secret,
        "deck-biology",
        { name: "Botany" },
        ifMatch,
      );
      expect(response.status).toBe(428);
      expect(await response.json()).toMatchObject({
        type: "urn:openstudy:problem:precondition_required",
        code: "precondition_required",
        status: 428,
      });
    }
    expect(await readDeck(harness, secret, "deck-biology")).toEqual(before);
  });

  test("a stale, weak, or malformed If-Match is 412 and nothing is written", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, { id: "deck-biology", name: "Biology" });
    const { secret } = harness.mintToken(alice, ["decks:write"]);
    const stale = await readDeck(harness, secret, "deck-biology");
    expect(
      harness.actAs(alice).collection.renameDeck({ deckId: "deck-biology", name: "Botany" }).ok,
    ).toBe(true);
    const current = await readDeck(harness, secret, "deck-biology");

    for (const ifMatch of [stale.etag, `W/${current.etag}`, "not-a-tag"]) {
      const response = await patchDeck(
        harness,
        secret,
        "deck-biology",
        { name: "Zoology" },
        ifMatch,
      );
      expect(response.status).toBe(412);
      expect(await response.json()).toMatchObject({ code: "precondition_failed", status: 412 });
    }
    expect(await readDeck(harness, secret, "deck-biology")).toEqual(current);
  });

  test("a list of entity tags matches when any is current", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, { id: "deck-biology", name: "Biology" });
    const { secret } = harness.mintToken(alice, ["decks:write"]);
    const { etag } = await readDeck(harness, secret, "deck-biology");

    const response = await patchDeck(
      harness,
      secret,
      "deck-biology",
      { name: "Botany" },
      `"stale", ${etag}`,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ name: "Botany" });
  });

  test("moves a Deck and changes its Deck Preset, then moves it back to the top level", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, { id: "deck-biology", name: "Biology" });
    createDeck(harness, alice, { id: "deck-cells", name: "Cells" });
    createDeckPreset(harness, alice, "preset-cram");
    const { secret } = harness.mintToken(alice, ["decks:write"]);

    const moved = await patchDeck(
      harness,
      secret,
      "deck-cells",
      { parentDeckId: "deck-biology", deckPresetId: "preset-cram" },
      (await readDeck(harness, secret, "deck-cells")).etag,
    );
    expect(moved.status).toBe(200);
    expect(await moved.json()).toMatchObject({
      name: "Cells",
      parentDeckId: "deck-biology",
      deckPresetId: "preset-cram",
    });

    const topLevel = await patchDeck(
      harness,
      secret,
      "deck-cells",
      { parentDeckId: null },
      moved.headers.get("etag") ?? "",
    );
    expect(topLevel.status).toBe(200);
    expect(await topLevel.json()).toMatchObject({
      parentDeckId: null,
      deckPresetId: "preset-cram",
    });
  });

  test("unknown, read-only, and mistyped fields are 422 with a pointer for each", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, { id: "deck-biology", name: "Biology" });
    const { secret } = harness.mintToken(alice, ["decks:write"]);
    const before = await readDeck(harness, secret, "deck-biology");

    const response = await patchDeck(
      harness,
      secret,
      "deck-biology",
      { name: "Botany", id: "deck-new", isDefault: true, overrides: {}, parentDeckId: 7 },
      before.etag,
    );

    expect(response.status).toBe(422);
    const problem = (await response.json()) as { code: string; errors: { pointer: string }[] };
    expect(problem.code).toBe("validation_failed");
    expect(problem.errors.map((error) => error.pointer).sort()).toEqual([
      "/id",
      "/isDefault",
      "/overrides",
      "/parentDeckId",
    ]);
    expect(await readDeck(harness, secret, "deck-biology")).toEqual(before);
  });

  test.each([
    ["an empty parentDeckId", { parentDeckId: "" }],
    ["a non-string parentDeckId", { parentDeckId: 7 }],
    ["an empty deckPresetId", { deckPresetId: "" }],
    ["a non-string deckPresetId", { deckPresetId: 7 }],
  ])("%s is the same 422 as on create, and nothing is written", async (_label, member) => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, { id: "deck-biology", name: "Biology" });
    const { secret } = harness.mintToken(alice, ["decks:write"]);
    const before = await readDeck(harness, secret, "deck-biology");

    const patched = await patchDeck(harness, secret, "deck-biology", member, before.etag);
    const created = await harness.request("/decks", {
      method: "POST",
      token: secret,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Cells", ...member }),
    });

    expect(patched.status).toBe(422);
    expect(created.status).toBe(422);
    const patchErrors = ((await patched.json()) as { errors: unknown[] }).errors;
    expect(patchErrors).toHaveLength(1);
    expect(patchErrors).toEqual(((await created.json()) as { errors: unknown[] }).errors);
    expect(await readDeck(harness, secret, "deck-biology")).toEqual(before);
  });

  test.each([
    ["an empty object", "{}"],
    ["malformed JSON", "{"],
    ["a JSON array", "[]"],
    ["an invalid Deck name", JSON.stringify({ name: "Bio::logy" })],
    ["a blank Deck name", JSON.stringify({ name: "  " })],
  ])("%s is 422", async (_label, body) => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, { id: "deck-biology", name: "Biology" });
    const { secret } = harness.mintToken(alice, ["decks:write"]);
    const before = await readDeck(harness, secret, "deck-biology");

    const response = await patchDeck(harness, secret, "deck-biology", body, before.etag);

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "validation_failed" });
    expect(await readDeck(harness, secret, "deck-biology")).toEqual(before);
  });

  test("a cyclic move is 422 and rolls back the rename sent with it", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, { id: "deck-biology", name: "Biology" });
    createDeck(harness, alice, { id: "deck-cells", name: "Cells", parentDeckId: "deck-biology" });
    const { secret } = harness.mintToken(alice, ["decks:write"]);

    for (const parentDeckId of ["deck-cells", "deck-biology"]) {
      const before = await readDeck(harness, secret, "deck-biology");
      const response = await patchDeck(
        harness,
        secret,
        "deck-biology",
        { name: "Botany", parentDeckId },
        before.etag,
      );

      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        code: "validation_failed",
        errors: [
          {
            pointer: "/parentDeckId",
            detail: "A Deck cannot be moved under itself or one of its descendants.",
          },
        ],
      });
      expect(await readDeck(harness, secret, "deck-biology")).toEqual(before);
    }
  });

  test("a missing, foreign, trashed, or Filtered parent and a foreign Deck Preset are one 422", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const bob = await harness.seedUser();
    createDeck(harness, alice, { id: "deck-biology", name: "Biology" });
    createDeck(harness, alice, { id: "deck-trashed", name: "Old" });
    expect(harness.actAs(alice).collection.trashDeck({ deckId: "deck-trashed" }).ok).toBe(true);
    const filtered = harness.actAs(alice).collection.createFilteredDeck({
      id: "filtered-alice",
      name: "Cram",
      filters: [{ search: "deck:Biology", limit: 10, order: "order_added" }],
      reschedule: false,
    });
    expect(filtered.ok).toBe(true);
    createDeck(harness, bob, { id: "deck-bob", name: "Chemistry" });
    createDeckPreset(harness, bob, "preset-bob");
    const { secret } = harness.mintToken(alice, ["decks:write"]);
    const before = await readDeck(harness, secret, "deck-biology");

    const parentDetails = new Set<string>();
    for (const parentDeckId of ["deck-missing", "deck-bob", "deck-trashed", "filtered-alice"]) {
      const response = await patchDeck(
        harness,
        secret,
        "deck-biology",
        { parentDeckId },
        before.etag,
      );
      expect(response.status).toBe(422);
      const problem = (await response.json()) as { errors: { pointer: string; detail: string }[] };
      expect(problem.errors).toHaveLength(1);
      expect(problem.errors[0]?.pointer).toBe("/parentDeckId");
      parentDetails.add(problem.errors[0]?.detail ?? "");
    }
    expect(parentDetails.size).toBe(1);

    const presetResponse = await patchDeck(
      harness,
      secret,
      "deck-biology",
      { deckPresetId: "preset-bob" },
      before.etag,
    );
    expect(presetResponse.status).toBe(422);
    expect(await presetResponse.json()).toMatchObject({
      errors: [{ pointer: "/deckPresetId" }],
    });
    expect(await readDeck(harness, secret, "deck-biology")).toEqual(before);
  });

  test("decks:write is required; decks:read and decks:delete are 403 and nothing is written", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, { id: "deck-biology", name: "Biology" });
    const reader = harness.mintToken(alice, ["decks:read"]);
    const before = await readDeck(harness, reader.secret, "deck-biology");

    for (const scope of ["decks:read", "decks:delete", "cards:write"] as const) {
      const { secret } = harness.mintToken(alice, [scope]);
      const response = await patchDeck(
        harness,
        secret,
        "deck-biology",
        { name: "Botany" },
        before.etag,
      );
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        code: "insufficient_scope",
        requiredScopes: ["decks:write"],
      });
    }
    expect(await readDeck(harness, reader.secret, "deck-biology")).toEqual(before);
  });

  test("a missing, foreign, trashed, or Filtered Deck is the shared 404", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const bob = await harness.seedUser();
    createDeck(harness, alice, { id: "deck-alice", name: "Biology" });
    createDeck(harness, alice, { id: "deck-trashed", name: "Old" });
    expect(harness.actAs(alice).collection.trashDeck({ deckId: "deck-trashed" }).ok).toBe(true);
    const filtered = harness.actAs(alice).collection.createFilteredDeck({
      id: "filtered-alice",
      name: "Cram",
      filters: [{ search: "deck:Biology", limit: 10, order: "order_added" }],
      reschedule: false,
    });
    expect(filtered.ok).toBe(true);
    createDeck(harness, bob, { id: "deck-bob", name: "Chemistry" });
    const bobToken = harness.mintToken(bob, ["decks:read"]);
    const bobDeck = await readDeck(harness, bobToken.secret, "deck-bob");
    const { secret } = harness.mintToken(alice, ["decks:write"]);
    const notFound = await (await harness.request("/decks/deck-missing", { token: secret })).text();

    for (const deckId of ["deck-missing", "deck-bob", "deck-trashed", "filtered-alice"]) {
      const response = await patchDeck(harness, secret, deckId, { name: "Mine" }, bobDeck.etag);
      expect(response.status).toBe(404);
      expect(await response.text()).toBe(notFound);
    }
    expect(await readDeck(harness, bobToken.secret, "deck-bob")).toEqual(bobDeck);
  });

  test("a change between the client's read and its write is 412, not overwritten", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, { id: "deck-biology", name: "Biology" });
    const { secret } = harness.mintToken(alice, ["decks:write"]);
    const { etag } = await readDeck(harness, secret, "deck-biology");

    // Two clients patch from the same read; their bodies are read concurrently, so both
    // pass every check outside the transaction before either writes.
    const responses = await Promise.all(
      ["Botany", "Zoology"].map((name) =>
        patchDeck(harness, secret, "deck-biology", { name }, etag),
      ),
    );

    expect(responses.map((response) => response.status).sort()).toEqual([200, 412]);
    const winner = responses.find((response) => response.status === 200);
    const winnerBody = (await winner?.json()) as { name: string };
    const current = await readDeck(harness, secret, "deck-biology");
    expect(current.body.name).toBe(winnerBody.name);
    expect(current.etag).toBe(winner?.headers.get("etag") ?? "");
  });

  test("a body over OPENSTUDY_MAX_API_BODY_BYTES is 413 and nothing is written", async () => {
    const harness = await harnesses.start({ OPENSTUDY_MAX_API_BODY_BYTES: "1024" });
    const alice = await harness.seedUser();
    createDeck(harness, alice, { id: "deck-biology", name: "Biology" });
    const { secret } = harness.mintToken(alice, ["decks:write"]);
    const before = await readDeck(harness, secret, "deck-biology");

    const response = await patchDeck(
      harness,
      secret,
      "deck-biology",
      { name: "B".repeat(1100) },
      before.etag,
    );

    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ code: "payload_too_large" });
    expect(await readDeck(harness, secret, "deck-biology")).toEqual(before);
  });
});
