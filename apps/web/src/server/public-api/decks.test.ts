import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { createPublicApiHarnessTracker, type PublicApiHarness } from "./test-harness";

const harnesses = createPublicApiHarnessTracker("openstudy-public-api-decks-");

afterEach(() => {
  setSystemTime();
  harnesses.cleanup();
});

const CREATED_AT = "2026-03-04T05:06:07.000Z";

function defaultPresetId(harness: PublicApiHarness, userId: string): string {
  const overview = harness.actAs(userId).collection.getCollectionOverview();
  if (!overview.ok) throw new Error(overview.error);
  return overview.data.defaultPresetId;
}

function createDeck(
  harness: PublicApiHarness,
  userId: string,
  input: { id: string; name: string; parentDeckId?: string | null },
): void {
  const result = harness.actAs(userId).collection.createDeck(input);
  if (!result.ok) throw new Error(result.error);
}

describe("GET /api/v1/decks/{id}", () => {
  test("returns the Deck projection with a strong ETag for a PAT with decks:read", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    setSystemTime(new Date(CREATED_AT));
    createDeck(harness, alice, { id: "deck-biology", name: "Biology" });
    createDeck(harness, alice, {
      id: "deck-cells",
      name: "Cells",
      parentDeckId: "deck-biology",
    });
    setSystemTime();
    const presetId = defaultPresetId(harness, alice);
    const { secret } = harness.mintToken(alice, ["decks:read"]);

    const response = await harness.request("/decks/deck-cells", { token: secret });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      id: "deck-cells",
      name: "Cells",
      parentDeckId: "deck-biology",
      deckPresetId: presetId,
      isDefault: false,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    });
    const etag = response.headers.get("etag");
    expect(etag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
  });

  test("the ETag is stable across reads and changes when the Deck changes", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, { id: "deck-biology", name: "Biology" });
    const { secret } = harness.mintToken(alice, ["decks:read"]);
    const read = async () => {
      const response = await harness.request("/decks/deck-biology", { token: secret });
      expect(response.status).toBe(200);
      return { etag: response.headers.get("etag"), body: await response.json() };
    };

    const first = await read();
    expect((await read()).etag).toBe(first.etag);

    const renamed = harness
      .actAs(alice)
      .collection.renameDeck({ deckId: "deck-biology", name: "Botany" });
    expect(renamed.ok).toBe(true);
    const after = await read();
    expect(after.body).toMatchObject({ name: "Botany" });
    expect(after.etag).not.toBe(first.etag);
  });

  test("a missing, Filtered, trashed, or other User's Deck returns one identical 404", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const bob = await harness.seedUser();
    createDeck(harness, alice, { id: "deck-alice", name: "Biology" });
    createDeck(harness, alice, { id: "deck-trashed", name: "Old" });
    expect(harness.actAs(alice).collection.trashDeck({ deckId: "deck-trashed" }).ok).toBe(true);
    createDeck(harness, bob, { id: "deck-bob", name: "Chemistry" });
    const filtered = harness.actAs(alice).collection.createFilteredDeck({
      id: "filtered-alice",
      name: "Cram",
      filters: [{ search: "deck:Biology", limit: 10, order: "order_added" }],
      reschedule: false,
    });
    expect(filtered.ok).toBe(true);
    const { secret } = harness.mintToken(alice, ["decks:read"]);

    const responses = await Promise.all(
      ["deck-missing", "filtered-alice", "deck-trashed", "deck-bob"].map((id) =>
        harness.request(`/decks/${id}`, { token: secret }),
      ),
    );

    const snapshots = await Promise.all(
      responses.map(async (response) => ({
        status: response.status,
        contentType: response.headers.get("content-type"),
        etag: response.headers.get("etag"),
        body: await response.text(),
      })),
    );
    const [first, ...rest] = snapshots;
    expect(rest).toHaveLength(3);
    expect(first).toMatchObject({
      status: 404,
      contentType: "application/problem+json",
      etag: null,
    });
    expect(JSON.parse(first?.body ?? "{}")).toEqual({
      type: "urn:openstudy:problem:not_found",
      title: "Not found",
      status: 404,
      detail: "The requested resource does not exist in this Collection.",
      code: "not_found",
    });
    for (const snapshot of rest) expect(snapshot).toEqual(first as typeof snapshot);
  });

  test.each([["decks:write"], ["decks:delete"]] as const)(
    "%s also grants reading a Deck",
    async (scope) => {
      const harness = await harnesses.start();
      const alice = await harness.seedUser();
      createDeck(harness, alice, { id: "deck-biology", name: "Biology" });
      const { secret } = harness.mintToken(alice, [scope]);

      const response = await harness.request("/decks/deck-biology", { token: secret });

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ id: "deck-biology", name: "Biology" });
    },
  );
});
