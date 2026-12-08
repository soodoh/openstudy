import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { createPublicApiHarnessTracker, type PublicApiHarness } from "./test-harness";

const harnesses = createPublicApiHarnessTracker("openstudy-public-api-decks-list-");

afterEach(() => {
  setSystemTime();
  harnesses.cleanup();
});

function createDeck(
  harness: PublicApiHarness,
  userId: string,
  input: { id: string; name: string; parentDeckId?: string | null },
): void {
  const result = harness.actAs(userId).collection.createDeck(input);
  if (!result.ok) throw new Error(result.error);
}

interface DeckPage {
  readonly items: readonly { readonly id: string; readonly [key: string]: unknown }[];
  readonly nextCursor: string | null;
}

async function listDecks(harness: PublicApiHarness, token: string, query = ""): Promise<DeckPage> {
  const response = await harness.request(`/decks${query}`, { token });
  expect(response.status).toBe(200);
  return (await response.json()) as DeckPage;
}

describe("GET /api/v1/decks", () => {
  test("lists the Collection's Decks oldest first with a null nextCursor on the last page", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["decks:read"]);
    // The Default Deck is created when the Collection is first used.
    const first = await listDecks(harness, secret);
    expect(first.items).toHaveLength(1);
    const defaultDeck = first.items[0];
    expect(defaultDeck).toMatchObject({ isDefault: true, parentDeckId: null });

    setSystemTime(new Date("2030-01-01T00:00:00.000Z"));
    createDeck(harness, alice, { id: "deck-biology", name: "Biology" });
    setSystemTime(new Date("2030-01-02T00:00:00.000Z"));
    createDeck(harness, alice, { id: "deck-cells", name: "Cells", parentDeckId: "deck-biology" });
    setSystemTime();

    const response = await harness.request("/decks", { token: secret });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("etag")).toBeNull();
    const page = (await response.json()) as DeckPage;
    expect(page.nextCursor).toBeNull();
    expect(page.items.map((deck) => deck.id)).toEqual([
      defaultDeck?.id as string,
      "deck-biology",
      "deck-cells",
    ]);
    expect(page.items[2]).toEqual({
      id: "deck-cells",
      name: "Cells",
      parentDeckId: "deck-biology",
      deckPresetId: defaultDeck?.deckPresetId,
      isDefault: false,
      createdAt: "2030-01-02T00:00:00.000Z",
      updatedAt: "2030-01-02T00:00:00.000Z",
    });
  });

  test("pages through Decks that share a createdAt exactly once each, in a stable order", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["decks:read"]);
    const defaultDeckId = (await listDecks(harness, secret)).items[0]?.id as string;
    setSystemTime(new Date("2030-01-01T00:00:00.000Z"));
    // Created out of ID order, all at the same instant: the ID breaks the tie.
    for (const id of ["deck-e", "deck-a", "deck-d", "deck-b", "deck-c"]) {
      createDeck(harness, alice, { id, name: id });
    }
    setSystemTime();

    const seen: string[] = [];
    const cursors: (string | null)[] = [];
    let cursor: string | null = null;
    do {
      const query: string = `?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const page = await listDecks(harness, secret, query);
      expect(page.items.length).toBeLessThanOrEqual(2);
      seen.push(...page.items.map((deck) => deck.id));
      cursor = page.nextCursor;
      cursors.push(cursor);
    } while (cursor);

    expect(seen).toEqual([defaultDeckId, "deck-a", "deck-b", "deck-c", "deck-d", "deck-e"]);
    expect(cursors.at(-1)).toBeNull();
    expect(cursors).toHaveLength(3);

    // The same cursor gives the same page again.
    const second = await listDecks(harness, secret, `?limit=2&cursor=${cursors[0]}`);
    expect(second.items.map((deck) => deck.id)).toEqual(["deck-b", "deck-c"]);
  });

  test("defaults to 50 Decks per page and honours a limit up to 100", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["decks:read"]);
    for (let index = 0; index < 120; index += 1) {
      createDeck(harness, alice, {
        id: `deck-${String(index).padStart(3, "0")}`,
        name: `D${index}`,
      });
    }

    const byDefault = await listDecks(harness, secret);
    expect(byDefault.items).toHaveLength(50);
    expect(byDefault.nextCursor).toEqual(expect.any(String));

    const max = await listDecks(harness, secret, "?limit=100");
    expect(max.items).toHaveLength(100);

    const rest = await listDecks(harness, secret, `?limit=100&cursor=${max.nextCursor}`);
    // 120 created plus the Default Deck.
    expect(rest.items).toHaveLength(21);
    expect(rest.nextCursor).toBeNull();
  });

  test.each(["0", "101", "-1", "abc", "1.5", "", "1e2"])(
    "limit=%p returns 422 validation_failed",
    async (limit) => {
      const harness = await harnesses.start();
      const alice = await harness.seedUser();
      const { secret } = harness.mintToken(alice, ["decks:read"]);

      const response = await harness.request(`/decks?limit=${limit}`, { token: secret });

      expect(response.status).toBe(422);
      expect(response.headers.get("content-type")).toBe("application/problem+json");
      expect(await response.json()).toEqual({
        type: "urn:openstudy:problem:validation_failed",
        title: "Validation failed",
        status: 422,
        detail: "The request has invalid input; see errors.",
        code: "validation_failed",
        errors: [{ parameter: "limit", detail: "Must be an integer from 1 to 100." }],
      });
    },
  );

  test("unknown or repeated query parameters return 422", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["decks:read"]);

    const unknown = await harness.request("/decks?parentId=deck-x", { token: secret });
    expect(unknown.status).toBe(422);
    expect(await unknown.json()).toMatchObject({
      errors: [{ parameter: "parentId" }],
    });

    const repeated = await harness.request("/decks?limit=2&limit=3", { token: secret });
    expect(repeated.status).toBe(422);
    expect(await repeated.json()).toMatchObject({ errors: [{ parameter: "limit" }] });
  });

  describe("cursors", () => {
    const INVALID_CURSOR_BODY = {
      type: "urn:openstudy:problem:validation_failed",
      title: "Validation failed",
      status: 422,
      detail: "The request has invalid input; see errors.",
      code: "validation_failed",
      errors: [
        {
          parameter: "cursor",
          detail: "The cursor is invalid or was issued for a different list request.",
        },
      ],
    };

    async function seedPagedCollection(harness: PublicApiHarness) {
      const alice = await harness.seedUser();
      const { secret } = harness.mintToken(alice, ["decks:read"]);
      createDeck(harness, alice, { id: "deck-biology", name: "Biology" });
      createDeck(harness, alice, { id: "deck-cells", name: "Cells", parentDeckId: "deck-biology" });
      createDeck(harness, alice, { id: "deck-dna", name: "DNA", parentDeckId: "deck-biology" });
      createDeck(harness, alice, { id: "deck-rna", name: "RNA", parentDeckId: "deck-biology" });
      const page = await listDecks(harness, secret, "?limit=1");
      const childPage = await listDecks(harness, secret, "?limit=1&parent=deck-biology");
      expect(page.nextCursor).toEqual(expect.any(String));
      expect(childPage.nextCursor).toEqual(expect.any(String));
      return {
        alice,
        secret,
        cursor: page.nextCursor as string,
        childCursor: childPage.nextCursor as string,
      };
    }

    async function expectInvalidCursor(response: Response): Promise<void> {
      expect(response.status).toBe(422);
      expect(response.headers.get("content-type")).toBe("application/problem+json");
      expect(await response.json()).toEqual(INVALID_CURSOR_BODY);
    }

    test("a cursor is opaque and does not reveal Deck fields", async () => {
      const harness = await harnesses.start();
      const { cursor } = await seedPagedCollection(harness);

      expect(cursor).not.toContain("deck-");
      expect(cursor).toMatch(/^[A-Za-z0-9._-]+$/);
    });

    test.each([
      ["garbage", () => "not-a-cursor"],
      ["empty", () => ""],
      ["truncated", (cursor: string) => cursor.slice(0, -1)],
      [
        "re-signed payload",
        (cursor: string) => {
          const [version, , signature] = cursor.split(".");
          const forged = Buffer.from(JSON.stringify([0, "deck-biology"])).toString("base64url");
          return `${version}.${forged}.${signature}`;
        },
      ],
      [
        "tampered signature",
        (cursor: string) => {
          const last = cursor.at(-1) === "A" ? "B" : "A";
          return `${cursor.slice(0, -1)}${last}`;
        },
      ],
      ["oversized", () => "v1.".padEnd(5000, "a")],
    ] as const)("a %s cursor returns 422 problem+json", async (_label, makeCursor) => {
      const harness = await harnesses.start();
      const { secret, cursor } = await seedPagedCollection(harness);

      const response = await harness.request(
        `/decks?cursor=${encodeURIComponent(makeCursor(cursor))}`,
        { token: secret },
      );

      await expectInvalidCursor(response);
    });

    test("a cursor reused with a different filter set returns 422", async () => {
      const harness = await harnesses.start();
      const { secret, cursor, childCursor } = await seedPagedCollection(harness);

      await expectInvalidCursor(
        await harness.request(`/decks?parent=deck-biology&cursor=${cursor}`, { token: secret }),
      );
      await expectInvalidCursor(
        await harness.request(`/decks?topLevel=true&cursor=${cursor}`, { token: secret }),
      );
      await expectInvalidCursor(
        await harness.request(`/decks?cursor=${childCursor}`, { token: secret }),
      );
      await expectInvalidCursor(
        await harness.request(`/decks?parent=deck-dna&cursor=${childCursor}`, { token: secret }),
      );
      // The limit may change between pages.
      const resized = await harness.request(
        `/decks?parent=deck-biology&limit=5&cursor=${childCursor}`,
        {
          token: secret,
        },
      );
      expect(resized.status).toBe(200);
      expect(((await resized.json()) as DeckPage).items.map((deck) => deck.id)).toEqual([
        "deck-dna",
        "deck-rna",
      ]);
    });

    test("another User's PAT cannot use a cursor; the 422 is identical to a garbage cursor", async () => {
      const harness = await harnesses.start();
      const { cursor } = await seedPagedCollection(harness);
      const bob = await harness.seedUser();
      createDeck(harness, bob, { id: "deck-bob", name: "Chemistry" });
      const bobToken = harness.mintToken(bob, ["decks:read"]);

      await expectInvalidCursor(
        await harness.request(`/decks?cursor=${cursor}`, { token: bobToken.secret }),
      );
    });

    test("another PAT of the same User can continue a cursor", async () => {
      const harness = await harnesses.start();
      const { alice, cursor } = await seedPagedCollection(harness);
      const other = harness.mintToken(alice, ["decks:write"]);

      const response = await harness.request(`/decks?cursor=${cursor}`, { token: other.secret });

      expect(response.status).toBe(200);
    });
  });

  describe("filters", () => {
    async function seedTree(harness: PublicApiHarness) {
      const alice = await harness.seedUser();
      const { secret } = harness.mintToken(alice, ["decks:read"]);
      createDeck(harness, alice, { id: "deck-biology", name: "Biology" });
      createDeck(harness, alice, { id: "deck-cells", name: "Cells", parentDeckId: "deck-biology" });
      createDeck(harness, alice, {
        id: "deck-mito",
        name: "Mitochondria",
        parentDeckId: "deck-cells",
      });
      createDeck(harness, alice, { id: "deck-genes", name: "Genes", parentDeckId: "deck-biology" });
      createDeck(harness, alice, { id: "deck-history", name: "History" });
      return { alice, secret };
    }

    test("parent returns only the direct children of that Deck", async () => {
      const harness = await harnesses.start();
      const { secret } = await seedTree(harness);

      const page = await listDecks(harness, secret, "?parent=deck-biology");

      expect(page.items.map((deck) => deck.id)).toEqual(["deck-cells", "deck-genes"]);
      expect(page.nextCursor).toBeNull();
    });

    test("topLevel=true returns only Decks without a parent", async () => {
      const harness = await harnesses.start();
      const { secret } = await seedTree(harness);

      const page = await listDecks(harness, secret, "?topLevel=true");

      expect(page.items.every((deck) => deck.parentDeckId === null)).toBe(true);
      expect(page.items.map((deck) => deck.id)).toEqual(
        expect.arrayContaining(["deck-biology", "deck-history"]),
      );
      expect(page.items).toHaveLength(3);
      expect(await listDecks(harness, secret, "?topLevel=false")).toEqual(
        await listDecks(harness, secret),
      );
    });

    test("an unknown, trashed, Filtered, or other User's parent gives the same empty page", async () => {
      const harness = await harnesses.start();
      const { alice, secret } = await seedTree(harness);
      createDeck(harness, alice, { id: "deck-old", name: "Old" });
      createDeck(harness, alice, { id: "deck-old-child", name: "Child", parentDeckId: "deck-old" });
      expect(harness.actAs(alice).collection.trashDeck({ deckId: "deck-old" }).ok).toBe(true);
      expect(
        harness.actAs(alice).collection.createFilteredDeck({
          id: "filtered-alice",
          name: "Cram",
          filters: [{ search: "deck:Biology", limit: 10, order: "order_added" }],
          reschedule: false,
        }).ok,
      ).toBe(true);
      const bob = await harness.seedUser();
      createDeck(harness, bob, { id: "deck-bob", name: "Chemistry" });
      createDeck(harness, bob, { id: "deck-bob-child", name: "Organic", parentDeckId: "deck-bob" });

      for (const parent of ["deck-missing", "deck-old", "filtered-alice", "deck-bob"]) {
        const response = await harness.request(`/decks?parent=${parent}`, { token: secret });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ items: [], nextCursor: null });
      }
    });

    test.each([
      ["parent=", "parent"],
      ["topLevel=yes", "topLevel"],
      ["parent=deck-biology&topLevel=true", "topLevel"],
    ])("%s returns 422", async (query, parameter) => {
      const harness = await harnesses.start();
      const { secret } = await seedTree(harness);

      const response = await harness.request(`/decks?${query}`, { token: secret });

      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ errors: [{ parameter }] });
    });

    test("trashed and Filtered Decks are never listed", async () => {
      const harness = await harnesses.start();
      const { alice, secret } = await seedTree(harness);
      expect(harness.actAs(alice).collection.trashDeck({ deckId: "deck-cells" }).ok).toBe(true);
      expect(
        harness.actAs(alice).collection.createFilteredDeck({
          id: "filtered-alice",
          name: "Cram",
          filters: [{ search: "deck:Biology", limit: 10, order: "order_added" }],
          reschedule: false,
        }).ok,
      ).toBe(true);

      const ids = (await listDecks(harness, secret)).items.map((deck) => deck.id);

      expect(ids).toEqual(expect.arrayContaining(["deck-biology", "deck-genes", "deck-history"]));
      expect(ids).not.toContain("deck-cells");
      expect(ids).not.toContain("deck-mito");
      expect(ids).not.toContain("filtered-alice");
      expect(ids).toHaveLength(4);
    });
  });

  test("another User's Decks are never listed", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const bob = await harness.seedUser();
    createDeck(harness, bob, { id: "deck-bob", name: "Chemistry" });
    const { secret } = harness.mintToken(alice, ["decks:read"]);

    const ids = (await listDecks(harness, secret)).items.map((deck) => deck.id);

    expect(ids).toHaveLength(1);
    expect(ids).not.toContain("deck-bob");
  });

  test("requires decks:read", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["notes:read"]);

    const response = await harness.request("/decks?cursor=garbage", { token: secret });

    expect(response.status).toBe(403);
  });
});
