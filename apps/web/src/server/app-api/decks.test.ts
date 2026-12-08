import { afterEach, describe, expect, test } from "bun:test";
import { DEFAULT_DECK_PRESET_CONFIG } from "@openstudy/domain";
import { type AppApiHarness, createAppApiHarnessTracker } from "./test-harness";

const tracker = createAppApiHarnessTracker("openstudy-app-api-decks-test-");

afterEach(() => tracker.cleanup());

interface DeckSummary {
  readonly id: string;
  readonly name: string;
  readonly parentDeckId: string | null;
  readonly presetId: string;
}

async function signedIn() {
  const harness = await tracker.start();
  const { userId, cookie } = await harness.signedInUser();
  const call = (method: Parameters<AppApiHarness["call"]>[0], path: string, json?: unknown) =>
    harness.call(method, path, { cookie, ...(json === undefined ? {} : { json }) });
  const deck = (deckId: string) => {
    const overview = harness.actAs(userId).collection.getCollectionOverview();
    if (!overview.ok) throw new Error(overview.error);
    return overview.data.decks.find((entry) => entry.id === deckId) as DeckSummary | undefined;
  };
  for (const [id, name, parentDeckId] of [
    ["deck-a", "A", null],
    ["deck-b", "B", null],
    ["deck-a-child", "Child", "deck-a"],
  ] as const) {
    const response = await call("POST", "/api/collection/decks", { id, name, parentDeckId });
    expect(response.status).toBe(201);
  }
  return { harness, userId, cookie, call, deck };
}

describe("POST /api/collection/decks", () => {
  test("creates a Deck (201) and answers a replay with 200", async () => {
    const { call } = await signedIn();
    const first = await call("POST", "/api/collection/decks", {
      id: "deck-new",
      name: "New",
      operationId: "op-create",
    });
    expect(first.status).toBe(201);
    const body = (await first.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ deckId: "deck-new", receipt: { replayed: false } });
    expect(body.overview).toBeDefined();

    const replay = await call("POST", "/api/collection/decks", {
      id: "deck-new",
      name: "New",
      operationId: "op-create",
    });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ deckId: "deck-new", receipt: { replayed: true } });
  });

  test("rejects a parent that is neither a string nor null", async () => {
    const { call } = await signedIn();
    const response = await call("POST", "/api/collection/decks", { name: "X", parentDeckId: 1 });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "parentDeckId must be a string or null." });
  });
});

describe("PATCH /api/collection/decks/$deckId", () => {
  test("renames, moves, and changes the Deck Preset in one request", async () => {
    const { harness, userId, call, deck } = await signedIn();
    const preset = harness.actAs(userId).collection.createDeckPreset({
      id: "preset-2",
      name: "Second",
      config: DEFAULT_DECK_PRESET_CONFIG,
    });
    expect(preset.ok).toBe(true);

    const response = await call("PATCH", "/api/collection/decks/deck-b", {
      name: "Biology",
      parentDeckId: "deck-a",
      presetId: "preset-2",
      overrides: { desiredRetention: 0.95 },
      operationId: "op-patch",
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(["deckId", "receipt", "overview"]);
    expect(body).toMatchObject({
      deckId: "deck-b",
      receipt: { operationId: "op-patch:update", commandType: "deck.update" },
    });
    expect(deck("deck-b")).toMatchObject({
      name: "Biology",
      parentDeckId: "deck-a",
      presetId: "preset-2",
    });
  });

  test("a patch whose move fails leaves the name unchanged, and its operation ID can be retried", async () => {
    const { call, deck } = await signedIn();
    const failed = await call("PATCH", "/api/collection/decks/deck-a", {
      name: "Renamed",
      parentDeckId: "deck-a-child",
      operationId: "op-cycle",
    });
    expect(failed.status).toBe(422);
    expect(await failed.json()).toMatchObject({ code: "INVARIANT_VIOLATION" });
    expect(deck("deck-a")).toMatchObject({ name: "A", parentDeckId: null });

    const retried = await call("PATCH", "/api/collection/decks/deck-a", {
      name: "Renamed",
      parentDeckId: "deck-b",
      operationId: "op-cycle",
    });
    expect(retried.status).toBe(200);
    expect(deck("deck-a")).toMatchObject({ name: "Renamed", parentDeckId: "deck-b" });
  });

  test("checks every member before writing: a bad parent type answers 400 without renaming", async () => {
    const { call, deck } = await signedIn();
    const response = await call("PATCH", "/api/collection/decks/deck-a", {
      name: "Renamed",
      parentDeckId: 5,
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "parentDeckId must be a string or null." });
    expect(deck("deck-a")?.name).toBe("A");
  });

  test("an empty patch answers 400", async () => {
    const { call } = await signedIn();
    const response = await call("PATCH", "/api/collection/decks/deck-a", {});
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "Provide name, parentDeckId, presetId, and/or overrides.",
    });
  });
});

describe("DELETE /api/collection/decks/$deckId", () => {
  test("moves a Deck to Trash with or without a JSON body", async () => {
    const { call, cookie, harness, deck } = await signedIn();
    const withBody = await call("DELETE", "/api/collection/decks/deck-b", {
      operationId: "op-del",
    });
    expect(withBody.status).toBe(200);
    expect(await withBody.json()).toMatchObject({
      deckId: "deck-b",
      receipt: { operationId: "op-del" },
    });
    expect(deck("deck-b")).toBeUndefined();

    const withoutBody = await harness.call("DELETE", "/api/collection/decks/deck-a", { cookie });
    expect(withoutBody.status).toBe(200);
    expect(deck("deck-a")).toBeUndefined();
  });
});

describe("Deck subtree actions", () => {
  test("unbury and apply-preset answer their members before the receipt", async () => {
    const { call } = await signedIn();
    const unburied = await call("POST", "/api/collection/decks/deck-a/unbury");
    expect(unburied.status).toBe(200);
    expect(Object.keys((await unburied.json()) as object)).toEqual([
      "deckId",
      "unburiedCardIds",
      "receipt",
      "overview",
    ]);

    const missing = await call("POST", "/api/collection/decks/deck-a/apply-preset", {});
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ error: "presetId is required." });
  });
});
