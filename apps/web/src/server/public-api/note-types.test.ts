import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { createPublicApiHarnessTracker, type PublicApiHarness } from "./test-harness";

const harnesses = createPublicApiHarnessTracker("openstudy-public-api-note-types-");

afterEach(() => {
  setSystemTime();
  harnesses.cleanup();
});

const CREATED_AT = "2026-03-04T05:06:07.000Z";

function createVocabularyNoteType(
  harness: PublicApiHarness,
  userId: string,
  options: { id?: string; deckOverrideId?: string | null } = {},
): string {
  // Card Template IDs are unique Instance-wide, so later copies get prefixed ones.
  const templatePrefix = options.id ? `${options.id}-` : "";
  const result = harness.actAs(userId).collection.createNoteType({
    id: options.id ?? "nt-vocabulary",
    name: "Vocabulary",
    kind: "standard",
    css: ".card { font-size: 22px; }",
    fields: [
      {
        id: "f-term",
        name: "Term",
        kind: "rich_text",
        ordinal: 0,
        sticky: true,
        rtl: false,
        isSortField: true,
      },
      {
        id: "f-definition",
        name: "Definition",
        kind: "plain_text",
        ordinal: 1,
        sticky: false,
        rtl: true,
      },
    ],
    cardTemplates: [
      {
        id: `${templatePrefix}tpl-recognize`,
        name: "Recognize",
        ordinal: 0,
        frontTemplate: "{{Term}}",
        backTemplate: "{{FrontSide}}<hr id=answer>{{Definition}}",
        deckOverrideId: options.deckOverrideId ?? null,
      },
      {
        id: `${templatePrefix}tpl-recall`,
        name: "Recall",
        ordinal: 1,
        frontTemplate: "{{Definition}}",
        backTemplate: "{{FrontSide}}<hr id=answer>{{Term}}",
        deckOverrideId: null,
      },
    ],
  });
  if (!result.ok) throw new Error(result.error);
  return result.data.noteTypeId;
}

const VOCABULARY = {
  id: "nt-vocabulary",
  name: "Vocabulary",
  kind: "standard",
  builtInKind: null,
  css: ".card { font-size: 22px; }",
  fields: [
    { id: "f-term", name: "Term", kind: "rich_text", ordinal: 0, isSortField: true },
    { id: "f-definition", name: "Definition", kind: "plain_text", ordinal: 1, isSortField: false },
  ],
  cardTemplates: [
    {
      id: "tpl-recognize",
      name: "Recognize",
      ordinal: 0,
      frontTemplate: "{{Term}}",
      backTemplate: "{{FrontSide}}<hr id=answer>{{Definition}}",
      deckOverrideId: null,
    },
    {
      id: "tpl-recall",
      name: "Recall",
      ordinal: 1,
      frontTemplate: "{{Definition}}",
      backTemplate: "{{FrontSide}}<hr id=answer>{{Term}}",
      deckOverrideId: null,
    },
  ],
  createdAt: CREATED_AT,
  updatedAt: CREATED_AT,
};

describe("GET /api/v1/note-types/{id}", () => {
  test("returns the Note Type's fields, Card Templates, and kind with a strong ETag", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    setSystemTime(new Date(CREATED_AT));
    createVocabularyNoteType(harness, alice);
    setSystemTime();
    const { secret } = harness.mintToken(alice, ["note-types:read"]);

    const response = await harness.request("/note-types/nt-vocabulary", { token: secret });

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("etag")).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
    expect(await response.json()).toEqual(VOCABULARY);
  });

  test("a Card Template's Deck override references the Deck by ID", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    expect(harness.actAs(alice).collection.createDeck({ id: "deck-vocab", name: "Vocab" }).ok).toBe(
      true,
    );
    createVocabularyNoteType(harness, alice, { id: "nt-routed", deckOverrideId: "deck-vocab" });
    const { secret } = harness.mintToken(alice, ["note-types:read"]);

    const response = await harness.request("/note-types/nt-routed", { token: secret });

    expect(response.status).toBe(200);
    const body = (await response.json()) as typeof VOCABULARY;
    expect(body.cardTemplates.map((template) => [template.id, template.deckOverrideId])).toEqual([
      ["nt-routed-tpl-recognize", "deck-vocab"],
      ["nt-routed-tpl-recall", null],
    ]);
  });
});

interface Page {
  readonly items: readonly { readonly id: string; readonly [key: string]: unknown }[];
  readonly nextCursor: string | null;
}

describe("GET /api/v1/note-types", () => {
  test("lists the Collection's Note Types oldest first, built-ins included", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const bob = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["note-types:read"]);
    const builtIns = (await (
      await harness.request("/note-types", { token: secret })
    ).json()) as Page;
    expect(builtIns.items.map((item) => item.builtInKind).sort()).toEqual([
      "basic",
      "basic_optional_reversed",
      "basic_reversed",
      "basic_type_in",
      "cloze",
      "image_occlusion",
    ]);
    expect(builtIns.items.find((item) => item.builtInKind === "cloze")).toMatchObject({
      kind: "cloze",
    });
    setSystemTime(new Date("2099-01-01T00:00:00.000Z"));
    createVocabularyNoteType(harness, alice);
    createVocabularyNoteType(harness, bob, { id: "nt-bob" });
    setSystemTime();

    const response = await harness.request("/note-types", { token: secret });

    expect(response.status).toBe(200);
    expect(response.headers.get("etag")).toBeNull();
    const page = (await response.json()) as Page;
    expect(page.nextCursor).toBeNull();
    expect(page.items.map((item) => item.id)).toEqual([
      ...builtIns.items.map((item) => item.id),
      "nt-vocabulary",
    ]);
    expect(page.items.at(-1)).toEqual({
      ...VOCABULARY,
      createdAt: "2099-01-01T00:00:00.000Z",
      updatedAt: "2099-01-01T00:00:00.000Z",
    });
  });

  test("pages with limit and cursor, each Note Type exactly once", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["note-types:read"]);
    setSystemTime(new Date("2099-01-01T00:00:00.000Z"));
    for (const id of ["nt-c", "nt-a", "nt-b"]) createVocabularyNoteType(harness, alice, { id });
    setSystemTime();
    const all = (await (await harness.request("/note-types", { token: secret })).json()) as Page;

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const query: string = `?limit=4${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const response = await harness.request(`/note-types${query}`, { token: secret });
      expect(response.status).toBe(200);
      const page = (await response.json()) as Page;
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor);

    expect(all.items).toHaveLength(9);
    expect(pages).toBe(3);
    expect(seen).toEqual(all.items.map((item) => item.id));
    expect(seen.slice(-3)).toEqual(["nt-a", "nt-b", "nt-c"]);
  });

  test("rejects unknown query parameters and a cursor from another list with 422", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["note-types:read", "decks:read"]);
    for (let index = 0; index < 2; index += 1) {
      const result = harness
        .actAs(alice)
        .collection.createDeck({ id: `deck-${index}`, name: `D${index}` });
      expect(result.ok).toBe(true);
    }
    const decks = (await (
      await harness.request("/decks?limit=1", { token: secret })
    ).json()) as Page;

    const unknown = await harness.request("/note-types?kind=cloze", { token: secret });
    const foreignCursor = await harness.request(
      `/note-types?cursor=${encodeURIComponent(decks.nextCursor ?? "")}`,
      { token: secret },
    );

    expect(unknown.status).toBe(422);
    expect(await unknown.json()).toMatchObject({ errors: [{ parameter: "kind" }] });
    expect(foreignCursor.status).toBe(422);
    expect(await foreignCursor.json()).toMatchObject({ errors: [{ parameter: "cursor" }] });
  });
});

describe("Note Type reads are scoped and Collection-bound", () => {
  test("the ETag is stable across reads and changes when the Note Type changes", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createVocabularyNoteType(harness, alice);
    const { secret } = harness.mintToken(alice, ["note-types:read"]);
    const read = async () => {
      const response = await harness.request("/note-types/nt-vocabulary", { token: secret });
      expect(response.status).toBe(200);
      return { etag: response.headers.get("etag"), body: await response.json() };
    };

    const first = await read();
    expect((await read()).etag).toBe(first.etag);

    const updated = harness.actAs(alice).collection.updateNoteType({
      noteTypeId: "nt-vocabulary",
      css: ".card { color: teal; }",
    });
    expect(updated.ok).toBe(true);
    const after = await read();
    expect(after.body).toMatchObject({ css: ".card { color: teal; }" });
    expect(after.etag).not.toBe(first.etag);
  });

  test("a missing or another User's Note Type returns one identical 404", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const bob = await harness.seedUser();
    createVocabularyNoteType(harness, bob, { id: "nt-bob" });
    const { secret } = harness.mintToken(alice, ["note-types:read"]);

    const snapshots = await Promise.all(
      ["nt-missing", "nt-bob"].map(async (id) => {
        const response = await harness.request(`/note-types/${id}`, { token: secret });
        return {
          status: response.status,
          etag: response.headers.get("etag"),
          body: await response.text(),
        };
      }),
    );

    expect(snapshots[0]).toMatchObject({ status: 404, etag: null });
    expect(JSON.parse(snapshots[0]?.body ?? "{}")).toMatchObject({ code: "not_found" });
    expect(snapshots[1]).toEqual(snapshots[0] as (typeof snapshots)[number]);
  });

  test.each(["/note-types", "/note-types/nt-vocabulary"])(
    "GET %s requires note-types:read",
    async (path) => {
      const harness = await harnesses.start();
      const alice = await harness.seedUser();
      createVocabularyNoteType(harness, alice);
      const { secret } = harness.mintToken(alice, ["decks:read", "deck-presets:read"]);

      const response = await harness.request(path, { token: secret });

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        code: "insufficient_scope",
        requiredScopes: ["note-types:read"],
      });
    },
  );

  test.each([
    ["POST", "/note-types"],
    ["PUT", "/note-types/nt-vocabulary"],
    ["PATCH", "/note-types/nt-vocabulary"],
    ["DELETE", "/note-types/nt-vocabulary"],
  ])("%s %s is not supported: 405 with Allow: GET", async (method, path) => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createVocabularyNoteType(harness, alice);
    const { secret } = harness.mintToken(alice, ["note-types:read"]);

    const response = await harness.request(path, {
      method,
      token: secret,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Renamed" }),
    });

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET");
    expect(await response.json()).toMatchObject({ code: "method_not_allowed" });
    const unchanged = await harness.request("/note-types/nt-vocabulary", { token: secret });
    expect(await unchanged.json()).toMatchObject({ name: "Vocabulary" });
  });
});
