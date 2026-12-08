import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { NoteType } from "@openstudy/domain";
import { createPublicApiHarnessTracker, type PublicApiHarness } from "./test-harness";

const harnesses = createPublicApiHarnessTracker("openstudy-public-api-cards-list-");

afterEach(() => {
  setSystemTime();
  harnesses.cleanup();
});

interface CardPage {
  readonly items: readonly {
    readonly id: string;
    readonly noteId: string;
    readonly homeDeckId: string;
    readonly [key: string]: unknown;
  }[];
  readonly nextCursor: string | null;
}

function createDeck(harness: PublicApiHarness, userId: string, id: string): void {
  const result = harness.actAs(userId).collection.createDeck({ id, name: id });
  if (!result.ok) throw new Error(result.error);
}

function basicReversed(harness: PublicApiHarness, userId: string): NoteType {
  const result = harness.actAs(userId).collection.getCollectionOverview();
  if (!result.ok) throw new Error(result.error);
  const noteType = result.data.noteTypes.find((nt) => nt.builtInKind === "basic_reversed");
  if (!noteType) throw new Error("No Basic (and reversed) Note Type");
  return noteType;
}

/** Creates a two-Card Note and returns its Card IDs in creation order. */
async function createNote(
  harness: PublicApiHarness,
  userId: string,
  input: { id: string; deckId: string; at?: string },
): Promise<string[]> {
  if (input.at) setSystemTime(new Date(input.at));
  const result = await harness.actAs(userId).collection.createStandardNote({
    id: input.id,
    noteTypeId: basicReversed(harness, userId).id,
    deckId: input.deckId,
    fields: { Front: `Front ${input.id}`, Back: "Back" },
    tags: [],
  });
  setSystemTime();
  if (!result.ok) throw new Error(result.error);
  return result.data.generatedCards.map((card) => card.id);
}

function moveCards(harness: PublicApiHarness, userId: string, ids: string[], deckId: string) {
  const moved = harness.actAs(userId).collection.executeBrowserBulkAction({
    action: "change_home_deck",
    mode: "cards",
    ids,
    targetDeckId: deckId,
  });
  if (!moved.ok) throw new Error(moved.error);
}

async function listCards(harness: PublicApiHarness, token: string, query = ""): Promise<CardPage> {
  const response = await harness.request(`/cards${query}`, { token });
  expect(response.status).toBe(200);
  return (await response.json()) as CardPage;
}

/** Follows `nextCursor` to the end and returns every Card ID in order. */
async function listAllCardIds(
  harness: PublicApiHarness,
  token: string,
  filters: string,
  limit: number,
): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | null = null;
  do {
    const params = new URLSearchParams(filters);
    params.set("limit", String(limit));
    if (cursor) params.set("cursor", cursor);
    const page = await listCards(harness, token, `?${params}`);
    ids.push(...page.items.map((card) => card.id));
    cursor = page.nextCursor;
  } while (cursor);
  return ids;
}

const sorted = (ids: readonly string[]) => [...ids].sort();

describe("GET /api/v1/cards", () => {
  test("lists active Cards oldest first, Card ID breaking ties, without an ETag", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, "deck-a");
    const second = await createNote(harness, alice, {
      id: "note-2",
      deckId: "deck-a",
      at: "2030-01-02T00:00:00.000Z",
    });
    const first = await createNote(harness, alice, {
      id: "note-1",
      deckId: "deck-a",
      at: "2030-01-01T00:00:00.000Z",
    });
    const { secret } = harness.mintToken(alice, ["cards:read"]);

    const response = await harness.request("/cards", { token: secret });

    expect(response.status).toBe(200);
    expect(response.headers.get("etag")).toBeNull();
    const page = (await response.json()) as CardPage;
    expect(page.nextCursor).toBeNull();
    expect(page.items.map((card) => card.id)).toEqual([...sorted(first), ...sorted(second)]);
    expect(page.items[0]).toEqual({
      id: sorted(first)[0] as string,
      noteId: "note-1",
      homeDeckId: "deck-a",
      cardTemplateId: expect.any(String),
      clozeOrdinal: null,
      occlusionGroupId: null,
      createdAt: "2030-01-01T00:00:00.000Z",
      updatedAt: "2030-01-01T00:00:00.000Z",
    });
    // Each listed Card is exactly what the get operation returns.
    const got = await harness.request(`/cards/${page.items[0]?.id}`, { token: secret });
    expect(await got.json()).toEqual(page.items[0]);
  });

  test("filters by Note, by Home Deck, and by both, paging within the filter", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, "deck-a");
    createDeck(harness, alice, "deck-b");
    const at = "2030-01-01T00:00:00.000Z";
    const n1 = await createNote(harness, alice, { id: "note-1", deckId: "deck-a", at });
    const n2 = await createNote(harness, alice, { id: "note-2", deckId: "deck-a", at });
    const n3 = await createNote(harness, alice, { id: "note-3", deckId: "deck-b", at });
    // Split note-1 across Home Decks: one Card in deck-a, one in deck-b.
    const [n1InA, n1InB] = sorted(n1) as [string, string];
    moveCards(harness, alice, [n1InB], "deck-b");
    const { secret } = harness.mintToken(alice, ["cards:read"]);

    expect(await listAllCardIds(harness, secret, "note=note-1", 1)).toEqual(sorted(n1));
    expect(await listAllCardIds(harness, secret, "homeDeck=deck-a", 1)).toEqual(
      sorted([n1InA, ...n2]),
    );
    expect(await listAllCardIds(harness, secret, "homeDeck=deck-b", 2)).toEqual(
      sorted([n1InB, ...n3]),
    );
    expect(await listAllCardIds(harness, secret, "note=note-1&homeDeck=deck-b", 1)).toEqual([
      n1InB,
    ]);
    expect(await listAllCardIds(harness, secret, "homeDeck=deck-a&note=note-3", 1)).toEqual([]);
  });

  test("a Card pulled into a Filtered Deck is still listed under its Home Deck", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, "deck-a");
    const cards = await createNote(harness, alice, { id: "note-1", deckId: "deck-a" });
    const filtered = harness.actAs(alice).collection.createFilteredDeck({
      id: "filtered-cram",
      name: "Cram",
      filters: [{ search: "deck:deck-a", limit: 10, order: "order_added" }],
      reschedule: false,
    });
    if (!filtered.ok) throw new Error(filtered.error);
    expect(filtered.data.pulledCount).toBe(2);
    const { secret } = harness.mintToken(alice, ["cards:read"]);

    const byHomeDeck = await listCards(harness, secret, "?homeDeck=deck-a");
    expect(sorted(byHomeDeck.items.map((card) => card.id))).toEqual(sorted(cards));
    expect(byHomeDeck.items.every((card) => card.homeDeckId === "deck-a")).toBe(true);
    expect((await listCards(harness, secret, "?homeDeck=filtered-cram")).items).toEqual([]);
  });

  test("never lists Cards in Trash or Cards of a trashed Note", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, "deck-a");
    const kept = await createNote(harness, alice, { id: "note-kept", deckId: "deck-a" });
    const [trashed] = await createNote(harness, alice, { id: "note-card", deckId: "deck-a" });
    expect(harness.actAs(alice).collection.trashCard({ cardId: trashed as string }).ok).toBe(true);
    await createNote(harness, alice, { id: "note-trashed", deckId: "deck-a" });
    expect(harness.actAs(alice).collection.trashNote({ noteId: "note-trashed" }).ok).toBe(true);
    const { secret } = harness.mintToken(alice, ["cards:read"]);

    const page = await listCards(harness, secret);

    const ids = page.items.map((card) => card.id);
    expect(ids).not.toContain(trashed);
    expect(page.items.some((card) => card.noteId === "note-trashed")).toBe(false);
    expect(ids).toEqual(expect.arrayContaining(kept));
    expect((await listCards(harness, secret, "?note=note-trashed")).items).toEqual([]);
  });

  test("a Note or Home Deck filter outside the Collection gives an empty page, never 404", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const bob = await harness.seedUser();
    createDeck(harness, alice, "deck-a");
    createDeck(harness, bob, "deck-bob");
    await createNote(harness, alice, { id: "note-alice", deckId: "deck-a" });
    await createNote(harness, bob, { id: "note-bob", deckId: "deck-bob" });
    const { secret } = harness.mintToken(alice, ["cards:read"]);

    for (const query of ["?note=note-bob", "?homeDeck=deck-bob", "?note=missing", "?homeDeck=x"]) {
      expect(await listCards(harness, secret, query)).toEqual({ items: [], nextCursor: null });
    }
  });

  test("empty filters, unknown parameters, and a cursor from another filter set return 422", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, "deck-a");
    await createNote(harness, alice, { id: "note-1", deckId: "deck-a" });
    const { secret } = harness.mintToken(alice, ["cards:read"]);

    const empty = await harness.request("/cards?note=&homeDeck=", { token: secret });
    expect(empty.status).toBe(422);
    expect(await empty.json()).toMatchObject({
      code: "validation_failed",
      errors: [
        { parameter: "note", detail: "Must be a Note ID." },
        { parameter: "homeDeck", detail: "Must be a Deck ID." },
      ],
    });

    const unknown = await harness.request("/cards?deck=deck-a", { token: secret });
    expect(unknown.status).toBe(422);
    expect(await unknown.json()).toMatchObject({ errors: [{ parameter: "deck" }] });

    const first = await listCards(harness, secret, "?note=note-1&limit=1");
    expect(first.nextCursor).toEqual(expect.any(String));
    const cursor = encodeURIComponent(first.nextCursor as string);
    const reused = await harness.request(`/cards?homeDeck=deck-a&limit=1&cursor=${cursor}`, {
      token: secret,
    });
    expect(reused.status).toBe(422);
    expect(await reused.json()).toMatchObject({ errors: [{ parameter: "cursor" }] });
    const continued = await listCards(harness, secret, `?note=note-1&limit=1&cursor=${cursor}`);
    expect(continued.items).toHaveLength(1);
  });

  test("a cursor issued for the Deck list is rejected by the Card list", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, "deck-a");
    createDeck(harness, alice, "deck-b");
    await createNote(harness, alice, { id: "note-1", deckId: "deck-a" });
    const { secret } = harness.mintToken(alice, ["cards:read", "decks:read"]);
    const decks = await harness.request("/decks?limit=1", { token: secret });
    const deckCursor = ((await decks.json()) as CardPage).nextCursor as string;

    const response = await harness.request(`/cards?cursor=${encodeURIComponent(deckCursor)}`, {
      token: secret,
    });

    expect(response.status).toBe(422);
  });

  test("requires cards:read", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["notes:read", "decks:read"]);

    const response = await harness.request("/cards?note=note-1", { token: secret });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ requiredScopes: ["cards:read"] });
  });
});
