import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { type BuiltInNoteTypeKind, serializeSearchPredicate } from "@openstudy/domain";
import { createPublicApiHarnessTracker, type PublicApiHarness } from "./test-harness";

const harnesses = createPublicApiHarnessTracker("openstudy-public-api-notes-");

afterEach(() => {
  setSystemTime();
  harnesses.cleanup();
});

const CREATED_AT = "2026-03-04T05:06:07.000Z";

interface CollectionFixture {
  readonly defaultDeckId: string;
  noteTypeId(kind: BuiltInNoteTypeKind): string;
}

function collectionFixture(harness: PublicApiHarness, userId: string): CollectionFixture {
  const overview = harness.actAs(userId).collection.getCollectionOverview();
  if (!overview.ok) throw new Error(overview.error);
  const { defaultDeckId, noteTypes } = overview.data;
  return {
    defaultDeckId,
    noteTypeId(kind) {
      const noteType = noteTypes.find((candidate) => candidate.builtInKind === kind);
      if (!noteType) throw new Error(`No ${kind} Note Type`);
      return noteType.id;
    },
  };
}

async function createNote(
  harness: PublicApiHarness,
  userId: string,
  input: {
    id: string;
    noteTypeId: string;
    deckId: string;
    fields: Record<string, string>;
    tags?: string[];
  },
): Promise<readonly string[]> {
  const result = await harness.actAs(userId).collection.createStandardNote({ tags: [], ...input });
  if (!result.ok) throw new Error(result.error);
  return result.data.generatedCards.map((card) => card.id);
}

describe("GET /api/v1/notes/{id}", () => {
  test("returns the Note projection with a strong ETag for a PAT with notes:read", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const collection = collectionFixture(harness, alice);
    const basicReversed = collection.noteTypeId("basic_reversed");
    setSystemTime(new Date(CREATED_AT));
    const cardIds = await createNote(harness, alice, {
      id: "note-japan",
      noteTypeId: basicReversed,
      deckId: collection.defaultDeckId,
      fields: { Front: "Capital of <b>Japan</b>", Back: "Tokyo" },
      tags: ["geo::asia", "Capitals"],
    });
    setSystemTime();
    const { secret } = harness.mintToken(alice, ["notes:read"]);

    const response = await harness.request("/notes/note-japan", { token: secret });

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("etag")).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toEqual({
      id: "note-japan",
      noteTypeId: basicReversed,
      fields: { Front: "Capital of <b>Japan</b>", Back: "Tokyo" },
      tags: ["Capitals", "geo::asia"],
      cardIds: expect.any(Array),
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    });
    expect(cardIds).toHaveLength(2);
    expect([...(body.cardIds as string[])].sort()).toEqual([...cardIds].sort());
  });

  test("cardIds lists only active Cards, and the ETag changes when the Note or its Cards change", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const collection = collectionFixture(harness, alice);
    const [forward, reverse] = await createNote(harness, alice, {
      id: "note-japan",
      noteTypeId: collection.noteTypeId("basic_reversed"),
      deckId: collection.defaultDeckId,
      fields: { Front: "Capital of Japan", Back: "Tokyo" },
    });
    const { secret } = harness.mintToken(alice, ["notes:read"]);
    const read = async () => {
      const response = await harness.request("/notes/note-japan", { token: secret });
      expect(response.status).toBe(200);
      return {
        etag: response.headers.get("etag"),
        body: (await response.json()) as { cardIds: string[]; tags: string[] },
      };
    };

    const first = await read();
    expect((await read()).etag).toBe(first.etag);

    expect(harness.actAs(alice).collection.trashCard({ cardId: reverse as string }).ok).toBe(true);
    const afterCardTrash = await read();
    expect(afterCardTrash.body.cardIds).toEqual([forward as string]);
    expect(afterCardTrash.etag).not.toBe(first.etag);

    expect(
      harness.actAs(alice).collection.updateNote({ noteId: "note-japan", tags: ["travel"] }).ok,
    ).toBe(true);
    const afterRetag = await read();
    expect(afterRetag.body.tags).toEqual(["travel"]);
    expect(afterRetag.etag).not.toBe(afterCardTrash.etag);
  });

  test("a missing, trashed, or other User's Note returns one identical 404", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const bob = await harness.seedUser();
    const aliceCollection = collectionFixture(harness, alice);
    const bobCollection = collectionFixture(harness, bob);
    await createNote(harness, alice, {
      id: "note-trashed",
      noteTypeId: aliceCollection.noteTypeId("basic"),
      deckId: aliceCollection.defaultDeckId,
      fields: { Front: "Old", Back: "Gone" },
    });
    expect(harness.actAs(alice).collection.trashNote({ noteId: "note-trashed" }).ok).toBe(true);
    await createNote(harness, bob, {
      id: "note-bob",
      noteTypeId: bobCollection.noteTypeId("basic"),
      deckId: bobCollection.defaultDeckId,
      fields: { Front: "Bob's", Back: "Note" },
    });
    const { secret } = harness.mintToken(alice, ["notes:read"]);

    const snapshots = await Promise.all(
      ["note-missing", "note-trashed", "note-bob"].map(async (id) => {
        const response = await harness.request(`/notes/${id}`, { token: secret });
        return {
          status: response.status,
          etag: response.headers.get("etag"),
          body: await response.text(),
        };
      }),
    );

    const [first, ...rest] = snapshots;
    expect(first?.status).toBe(404);
    expect(first?.etag).toBeNull();
    expect(JSON.parse(first?.body ?? "{}")).toMatchObject({ code: "not_found" });
    for (const snapshot of rest) expect(snapshot).toEqual(first as typeof snapshot);
  });

  test("requires notes:read, which notes:write and notes:delete imply", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const collection = collectionFixture(harness, alice);
    await createNote(harness, alice, {
      id: "note-japan",
      noteTypeId: collection.noteTypeId("basic"),
      deckId: collection.defaultDeckId,
      fields: { Front: "Capital of Japan", Back: "Tokyo" },
    });
    const statusFor = async (scope: "decks:read" | "notes:write" | "notes:delete") => {
      const { secret } = harness.mintToken(alice, [scope]);
      const response = await harness.request("/notes/note-japan", { token: secret });
      return response.status;
    };

    expect(await statusFor("decks:read")).toBe(403);
    expect(await statusFor("notes:write")).toBe(200);
    expect(await statusFor("notes:delete")).toBe(200);
  });
});

interface NotePage {
  readonly items: readonly { readonly id: string; readonly [key: string]: unknown }[];
  readonly nextCursor: string | null;
}

async function listNotes(harness: PublicApiHarness, token: string, query = ""): Promise<NotePage> {
  const response = await harness.request(`/notes${query}`, { token });
  expect(response.status).toBe(200);
  expect(response.headers.get("etag")).toBeNull();
  return (await response.json()) as NotePage;
}

async function listAllNoteIds(
  harness: PublicApiHarness,
  token: string,
  filters = "",
  limit = 2,
): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | null = null;
  do {
    const cursorParam: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
    const page = await listNotes(harness, token, `?limit=${limit}${filters}${cursorParam}`);
    expect(page.items.length).toBeLessThanOrEqual(limit);
    ids.push(...page.items.map((note) => note.id));
    cursor = page.nextCursor;
  } while (cursor);
  return ids;
}

describe("GET /api/v1/notes", () => {
  test("pages through active Notes oldest first, each exactly once, without Notes in Trash", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const collection = collectionFixture(harness, alice);
    const basic = collection.noteTypeId("basic");
    setSystemTime(new Date("2030-01-01T00:00:00.000Z"));
    // Created out of ID order at one instant: the ID breaks the tie.
    for (const id of ["note-e", "note-a", "note-trashed", "note-d", "note-b"]) {
      await createNote(harness, alice, {
        id,
        noteTypeId: basic,
        deckId: collection.defaultDeckId,
        fields: { Front: id, Back: "back" },
      });
    }
    setSystemTime(new Date("2029-12-31T00:00:00.000Z"));
    await createNote(harness, alice, {
      id: "note-z-oldest",
      noteTypeId: basic,
      deckId: collection.defaultDeckId,
      fields: { Front: "oldest", Back: "back" },
    });
    setSystemTime();
    expect(harness.actAs(alice).collection.trashNote({ noteId: "note-trashed" }).ok).toBe(true);
    const { secret } = harness.mintToken(alice, ["notes:read"]);

    expect(await listAllNoteIds(harness, secret)).toEqual([
      "note-z-oldest",
      "note-a",
      "note-b",
      "note-d",
      "note-e",
    ]);
    const firstPage = await listNotes(harness, secret);
    expect(firstPage.nextCursor).toBeNull();
    expect(firstPage.items[0]).toEqual({
      id: "note-z-oldest",
      noteTypeId: basic,
      fields: { Front: "oldest", Back: "back" },
      tags: [],
      cardIds: [expect.any(String)],
      createdAt: "2029-12-31T00:00:00.000Z",
      updatedAt: "2029-12-31T00:00:00.000Z",
    });
  });

  test("a Note whose Cards are all in Trash is still listed, with empty cardIds", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const collection = collectionFixture(harness, alice);
    const [cardId] = await createNote(harness, alice, {
      id: "note-japan",
      noteTypeId: collection.noteTypeId("basic"),
      deckId: collection.defaultDeckId,
      fields: { Front: "Capital of Japan", Back: "Tokyo" },
    });
    expect(harness.actAs(alice).collection.trashCard({ cardId: cardId as string }).ok).toBe(true);
    const { secret } = harness.mintToken(alice, ["notes:read"]);

    const page = await listNotes(harness, secret, "?text=japan");

    expect(page.items).toEqual([expect.objectContaining({ id: "note-japan", cardIds: [] })]);
  });

  test("noteType lists only that Note Type's Notes; an ID outside the Collection matches nothing", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const bob = await harness.seedUser();
    const collection = collectionFixture(harness, alice);
    const basic = collection.noteTypeId("basic");
    for (const [id, noteTypeId] of [
      ["note-basic-1", basic],
      ["note-reversed", collection.noteTypeId("basic_reversed")],
      ["note-basic-2", basic],
    ] as const) {
      await createNote(harness, alice, {
        id,
        noteTypeId,
        deckId: collection.defaultDeckId,
        fields: { Front: id, Back: "back" },
      });
    }
    const { secret } = harness.mintToken(alice, ["notes:read"]);

    expect(
      (await listAllNoteIds(harness, secret, `&noteType=${encodeURIComponent(basic)}`)).sort(),
    ).toEqual(["note-basic-1", "note-basic-2"]);
    const bobBasic = collectionFixture(harness, bob).noteTypeId("basic");
    expect(await listNotes(harness, secret, `?noteType=${encodeURIComponent(bobBasic)}`)).toEqual({
      items: [],
      nextCursor: null,
    });
    expect(await listNotes(harness, secret, "?noteType=missing")).toEqual({
      items: [],
      nextCursor: null,
    });
  });

  test("tag matches the Tag and its `::` descendants, case-insensitively", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const collection = collectionFixture(harness, alice);
    for (const [id, tags] of [
      ["note-bio", ["Bio"]],
      ["note-cells", ["bio::cells"]],
      ["note-mito", ["Bio::Cells::Mito", "exam"]],
      ["note-biology", ["Biology"]],
      ["note-chem-bio", ["chem::bio"]],
      ["note-untagged", []],
    ] as const) {
      await createNote(harness, alice, {
        id,
        noteTypeId: collection.noteTypeId("basic"),
        deckId: collection.defaultDeckId,
        fields: { Front: id, Back: "back" },
        tags: [...tags],
      });
    }
    const { secret } = harness.mintToken(alice, ["notes:read"]);
    const idsForTag = async (tag: string) =>
      (await listAllNoteIds(harness, secret, `&tag=${encodeURIComponent(tag)}`, 1)).sort();

    expect(await idsForTag("bio")).toEqual(["note-bio", "note-cells", "note-mito"]);
    expect(await idsForTag("BIO::cells")).toEqual(["note-cells", "note-mito"]);
    expect(await idsForTag(" bio :: cells :: mito ")).toEqual(["note-mito"]);
    expect(await idsForTag("missing")).toEqual([]);
  });

  test("text is a case-insensitive substring of any normalized field value", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const collection = collectionFixture(harness, alice);
    const basic = collection.noteTypeId("basic");
    for (const [id, noteTypeId, fields] of [
      ["note-japan", basic, { Front: "Capital of <b>Japan</b>", Back: "Tokyo" }],
      ["note-rnd", basic, { Front: "R&amp;D budget", Back: "Spend" }],
      [
        "note-cloze",
        collection.noteTypeId("cloze"),
        { Text: "{{c1::Mitochondria}} make ATP", "Back Extra": "" },
      ],
      ["note-kyoto", basic, { Front: "Old capital", Back: "Kyoto" }],
    ] as const) {
      await createNote(harness, alice, {
        id,
        noteTypeId,
        deckId: collection.defaultDeckId,
        fields: { ...fields },
      });
    }
    const { secret } = harness.mintToken(alice, ["notes:read"]);
    const idsForText = async (text: string) =>
      (await listAllNoteIds(harness, secret, `&text=${encodeURIComponent(text)}`, 1)).sort();

    expect(await idsForText("OF JAPAN")).toEqual(["note-japan"]);
    expect(await idsForText("r&d")).toEqual(["note-rnd"]);
    expect(await idsForText("mitochondria make")).toEqual(["note-cloze"]);
    expect(await idsForText("kyo")).toEqual(["note-japan", "note-kyoto"]);
    expect(await idsForText("capital")).toEqual(["note-japan", "note-kyoto"]);
    expect(await idsForText("osaka")).toEqual([]);
  });

  test("combined filters match the Browser's search for the equivalent query", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const collection = collectionFixture(harness, alice);
    const kinds = ["basic", "basic_reversed", "cloze"] as const;
    const noteTypeNames = new Map<string, string>();
    const overview = harness.actAs(alice).collection.getCollectionOverview();
    if (!overview.ok) throw new Error(overview.error);
    for (const noteType of overview.data.noteTypes) noteTypeNames.set(noteType.id, noteType.name);
    const texts = ["Mitochondria <i>make</i> ATP", "Cell WALL &amp; membrane", "Kyoto temples"];
    const tagSets = [["Bio::Cells"], ["bio::cells::Mito", "exam"], ["Biology"], ["exam"], []];
    let index = 0;
    for (const kind of kinds) {
      for (const text of texts) {
        for (const tags of tagSets.slice(index % 2, (index % 2) + 3)) {
          index += 1;
          const fields: Record<string, string> =
            kind === "cloze"
              ? { Text: `{{c1::${text}}}`, "Back Extra": "" }
              : { Front: text, Back: `answer ${index}` };
          await createNote(harness, alice, {
            id: `note-${String(index).padStart(2, "0")}`,
            noteTypeId: collection.noteTypeId(kind),
            deckId: collection.defaultDeckId,
            fields,
            tags,
          });
        }
      }
    }
    expect(harness.actAs(alice).collection.trashNote({ noteId: "note-01" }).ok).toBe(true);
    const { secret } = harness.mintToken(alice, ["notes:read"]);

    const browserNoteIds = (filters: { noteType?: string; tag?: string; text?: string }) => {
      const query = [
        filters.noteType &&
          serializeSearchPredicate({
            type: "note_type",
            name: noteTypeNames.get(filters.noteType) as string,
          }),
        filters.tag && serializeSearchPredicate({ type: "tag", tag: filters.tag }),
        filters.text &&
          serializeSearchPredicate({ type: "text", value: filters.text, quoted: true }),
      ]
        .filter(Boolean)
        .join(" ");
      const result = harness
        .actAs(alice)
        .collection.queryCollectionBrowser({ mode: "notes", query });
      if (!result.ok) throw new Error(result.error);
      expect(result.data.valid).toBe(true);
      return result.data.notes.map((note) => note.noteId).sort();
    };

    const combinations = [
      { tag: "bio::cells" },
      { tag: "EXAM" },
      { text: "cell wall & MEMBRANE" },
      { text: "make atp" },
      { noteType: collection.noteTypeId("cloze"), tag: "bio" },
      { noteType: collection.noteTypeId("basic"), text: "kyoto" },
      { tag: "Bio::Cells", text: "temples" },
      { noteType: collection.noteTypeId("basic_reversed"), tag: "exam", text: "mitochondria" },
    ];
    for (const filters of combinations) {
      const query = Object.entries(filters)
        .map(([name, value]) => `&${name}=${encodeURIComponent(value)}`)
        .join("");
      const expected = browserNoteIds(filters);
      expect(expected.length).toBeGreaterThan(0);
      expect((await listAllNoteIds(harness, secret, query)).sort()).toEqual(expected);
    }
  });

  test("invalid filters are a 422 naming each parameter", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["notes:read"]);

    const response = await harness.request(
      `/notes?noteType=&tag=${encodeURIComponent("has space")}&text=${encodeURIComponent("<b> </b>")}&deck=x`,
      { token: secret },
    );

    expect(response.status).toBe(422);
    const body = (await response.json()) as { code: string; errors: { parameter: string }[] };
    expect(body.code).toBe("validation_failed");
    expect(body.errors.map((error) => error.parameter).sort()).toEqual([
      "deck",
      "noteType",
      "tag",
      "text",
    ]);
  });

  test("a cursor only continues the same filters; equivalent spellings of a Tag share it", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const collection = collectionFixture(harness, alice);
    for (const id of ["note-a", "note-b", "note-c"]) {
      await createNote(harness, alice, {
        id,
        noteTypeId: collection.noteTypeId("basic"),
        deckId: collection.defaultDeckId,
        fields: { Front: `cell ${id}`, Back: "back" },
        tags: ["Bio::Cells"],
      });
    }
    const { secret } = harness.mintToken(alice, ["notes:read"]);
    const first = await listNotes(harness, secret, "?limit=1&tag=bio::cells&text=cell");
    const cursor = encodeURIComponent(first.nextCursor as string);

    const sameFilters = await listNotes(
      harness,
      secret,
      `?limit=1&text=cell&tag=${encodeURIComponent(" BIO :: Cells ")}&cursor=${cursor}`,
    );
    expect(sameFilters.items.map((note) => note.id)).toEqual(["note-b"]);

    for (const changed of [
      "&tag=bio::cells",
      "&tag=bio&text=cell",
      "&tag=bio::cells&text=cells",
      `&tag=bio::cells&text=cell&noteType=${encodeURIComponent(collection.noteTypeId("basic"))}`,
    ]) {
      const response = await harness.request(`/notes?limit=1${changed}&cursor=${cursor}`, {
        token: secret,
      });
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        code: "validation_failed",
        errors: [{ parameter: "cursor" }],
      });
    }
  });
});
