import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { createPublicApiHarnessTracker, type PublicApiHarness } from "./test-harness";

const harnesses = createPublicApiHarnessTracker("openstudy-public-api-cards-write-");

afterEach(() => {
  setSystemTime();
  harnesses.cleanup();
});

const CREATED_AT = "2026-03-04T05:06:07.000Z";
const PATCHED_AT = "2026-03-05T08:09:10.000Z";

function createDeck(harness: PublicApiHarness, userId: string, id: string, name = id): void {
  const result = harness.actAs(userId).collection.createDeck({ id, name });
  if (!result.ok) throw new Error(result.error);
}

/** Creates a Basic (and reversed card) Note in `deckId` and returns its two Card IDs. */
async function createSiblingCards(
  harness: PublicApiHarness,
  userId: string,
  input: { noteId: string; deckId: string },
): Promise<readonly [string, string]> {
  const overview = harness.actAs(userId).collection.getCollectionOverview();
  if (!overview.ok) throw new Error(overview.error);
  const noteType = overview.data.noteTypes.find((nt) => nt.builtInKind === "basic_reversed");
  if (!noteType) throw new Error("No built-in basic_reversed Note Type");
  const result = await harness.actAs(userId).collection.createStandardNote({
    id: input.noteId,
    noteTypeId: noteType.id,
    deckId: input.deckId,
    fields: { Front: "Mitochondria", Back: "Powerhouse" },
    tags: [],
  });
  if (!result.ok) throw new Error(result.error);
  const [first, second] = result.data.generatedCards;
  if (!first || !second) throw new Error("Expected two Cards");
  return [first.id, second.id];
}

async function readCard(
  harness: PublicApiHarness,
  secret: string,
  cardId: string,
): Promise<{ readonly status: number; readonly etag: string; readonly body: unknown }> {
  const response = await harness.request(`/cards/${cardId}`, { token: secret });
  return {
    status: response.status,
    etag: response.headers.get("etag") ?? "",
    body: await response.json(),
  };
}

function patchCard(
  harness: PublicApiHarness,
  secret: string,
  cardId: string,
  body: unknown,
  ifMatch?: string,
): Promise<Response> {
  return harness.request(`/cards/${cardId}`, {
    method: "PATCH",
    token: secret,
    headers: {
      "content-type": "application/json",
      ...(ifMatch === undefined ? {} : { "if-match": ifMatch }),
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("PATCH /api/v1/cards/{id}", () => {
  test("a matching If-Match moves the Card to another Home Deck and returns the new projection and ETag", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, "deck-biology", "Biology");
    createDeck(harness, alice, "deck-chemistry", "Chemistry");
    setSystemTime(new Date(CREATED_AT));
    const [cardId, siblingId] = await createSiblingCards(harness, alice, {
      noteId: "note-1",
      deckId: "deck-biology",
    });
    setSystemTime();
    const { secret } = harness.mintToken(alice, ["cards:write"]);
    const before = await readCard(harness, secret, cardId);

    setSystemTime(new Date(PATCHED_AT));
    const response = await patchCard(
      harness,
      secret,
      cardId,
      { homeDeckId: "deck-chemistry" },
      before.etag,
    );
    setSystemTime();

    expect(response.status).toBe(200);
    const etag = response.headers.get("etag");
    expect(etag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
    expect(etag).not.toBe(before.etag);
    expect(await response.json()).toEqual({
      ...(before.body as object),
      homeDeckId: "deck-chemistry",
      updatedAt: PATCHED_AT,
    });
    const after = await readCard(harness, secret, cardId);
    expect(after.etag).toBe(etag ?? "");
    expect((await readCard(harness, secret, siblingId)).body).toMatchObject({
      homeDeckId: "deck-biology",
    });
  });

  test("a missing, trashed, Filtered, or other User's Deck is one identical 422 and nothing is written", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const bob = await harness.seedUser();
    createDeck(harness, alice, "deck-biology", "Biology");
    createDeck(harness, alice, "deck-trashed", "Old");
    createDeck(harness, bob, "deck-bob", "Chemistry");
    const trashed = harness.actAs(alice).collection.trashDeck({ deckId: "deck-trashed" });
    if (!trashed.ok) throw new Error(trashed.error);
    const [cardId] = await createSiblingCards(harness, alice, {
      noteId: "note-1",
      deckId: "deck-biology",
    });
    const filtered = harness.actAs(alice).collection.createFilteredDeck({
      id: "filtered-cram",
      name: "Cram",
      filters: [{ search: "deck:Nothing", limit: 10, order: "order_added" }],
      reschedule: false,
    });
    if (!filtered.ok) throw new Error(filtered.error);
    const { secret } = harness.mintToken(alice, ["cards:write"]);
    const before = await readCard(harness, secret, cardId);

    const bodies: unknown[] = [];
    for (const homeDeckId of ["deck-missing", "deck-trashed", "filtered-cram", "deck-bob"]) {
      const response = await patchCard(harness, secret, cardId, { homeDeckId }, before.etag);
      expect(response.status).toBe(422);
      bodies.push(await response.json());
    }

    expect(bodies[0]).toMatchObject({
      code: "validation_failed",
      errors: [{ pointer: "/homeDeckId" }],
    });
    expect(new Set(bodies.map((body) => JSON.stringify(body))).size).toBe(1);
    expect(await readCard(harness, secret, cardId)).toEqual(before);
  });

  test("any field other than homeDeckId is a 422 naming it, and nothing is written", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, "deck-biology", "Biology");
    createDeck(harness, alice, "deck-chemistry", "Chemistry");
    const [cardId] = await createSiblingCards(harness, alice, {
      noteId: "note-1",
      deckId: "deck-biology",
    });
    const { secret } = harness.mintToken(alice, ["cards:write"]);
    const before = await readCard(harness, secret, cardId);

    const cases: [unknown, { pointer: string; detail: string }[]][] = [
      [
        { homeDeckId: "deck-chemistry", noteId: "note-2" },
        [{ pointer: "/noteId", detail: '"noteId" is read-only.' }],
      ],
      [
        { homeDeckId: "deck-chemistry", suspended: true },
        [{ pointer: "/suspended", detail: '"suspended" is not a field of this request.' }],
      ],
      [
        { homeDeckId: "deck-chemistry", fields: { Front: "Edited" } },
        [{ pointer: "/fields", detail: '"fields" is not a field of this request.' }],
      ],
      [
        { due: "2026-04-01" },
        [{ pointer: "/due", detail: '"due" is not a field of this request.' }],
      ],
      [{ homeDeckId: 7 }, [{ pointer: "/homeDeckId", detail: "Must be a Deck ID." }]],
      [{ homeDeckId: null }, [{ pointer: "/homeDeckId", detail: "Must be a Deck ID." }]],
      [{}, [{ pointer: "", detail: "Provide homeDeckId." }]],
      [[], [{ pointer: "", detail: "The request body must be a JSON object." }]],
    ];
    for (const [body, errors] of cases) {
      const response = await patchCard(harness, secret, cardId, body, before.etag);
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ code: "validation_failed", errors });
    }
    expect(await readCard(harness, secret, cardId)).toEqual(before);
  });

  test("a body over OPENSTUDY_MAX_API_BODY_BYTES is 413 and nothing is written", async () => {
    const harness = await harnesses.start({ OPENSTUDY_MAX_API_BODY_BYTES: "1024" });
    const alice = await harness.seedUser();
    createDeck(harness, alice, "deck-biology", "Biology");
    const [cardId] = await createSiblingCards(harness, alice, {
      noteId: "note-1",
      deckId: "deck-biology",
    });
    const { secret } = harness.mintToken(alice, ["cards:write"]);
    const before = await readCard(harness, secret, cardId);

    const response = await patchCard(
      harness,
      secret,
      cardId,
      { homeDeckId: "D".repeat(1100) },
      before.etag,
    );

    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ code: "payload_too_large" });
    expect(await readCard(harness, secret, cardId)).toEqual(before);
  });
});

function trashCard(
  harness: PublicApiHarness,
  secret: string,
  cardId: string,
  ifMatch?: string,
): Promise<Response> {
  return harness.request(`/cards/${cardId}`, {
    method: "DELETE",
    token: secret,
    headers: ifMatch === undefined ? {} : { "if-match": ifMatch },
  });
}

function noteDetail(harness: PublicApiHarness, userId: string, noteId: string) {
  const detail = harness.actAs(userId).collection.getNoteDetail(noteId);
  if (!detail.ok) throw new Error(detail.error);
  return detail.data;
}

describe("DELETE /api/v1/cards/{id}", () => {
  test("moves exactly that Card to Trash, keeps its Note, and the web Trash restores it with its Scheduling State", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, "deck-biology", "Biology");
    const [cardId, siblingId] = await createSiblingCards(harness, alice, {
      noteId: "note-1",
      deckId: "deck-biology",
    });
    const scheduled = harness.actAs(alice).collection.executeBrowserBulkAction({
      action: "set_due_date",
      cardIds: [cardId],
      minOffsetDays: 9,
      maxOffsetDays: 9,
      updateInterval: true,
    });
    if (!scheduled.ok) throw new Error(scheduled.error);
    const schedulingBefore = noteDetail(harness, alice, "note-1").cards.find(
      (card) => card.id === cardId,
    )?.scheduling;
    expect(schedulingBefore?.state).not.toBe("new");
    const { secret } = harness.mintToken(alice, ["cards:delete"]);
    const before = await readCard(harness, secret, cardId);

    const response = await trashCard(harness, secret, cardId, before.etag);

    expect(response.status).toBe(204);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe("");
    expect((await readCard(harness, secret, cardId)).status).toBe(404);
    expect((await readCard(harness, secret, siblingId)).status).toBe(200);
    expect(noteDetail(harness, alice, "note-1").note.trashedAt).toBeNull();
    const trash = harness.actAs(alice).collection.getCollectionTrash();
    if (!trash.ok) throw new Error(trash.error);
    expect(trash.data.items.map((item) => [item.kind, item.id])).toEqual([["card", cardId]]);

    const restored = harness.actAs(alice).collection.restoreTrashItems({ cardIds: [cardId] });
    if (!restored.ok) throw new Error(restored.error);

    expect(await readCard(harness, secret, cardId)).toMatchObject({
      status: 200,
      body: { homeDeckId: "deck-biology" },
    });
    expect(
      noteDetail(harness, alice, "note-1").cards.find((card) => card.id === cardId)?.scheduling,
    ).toEqual(schedulingBefore);
  });
});

/** Each conditional Card write, with the narrowest scope that grants it. */
const CARD_WRITES = [
  {
    method: "PATCH",
    scope: "cards:write",
    send: (harness: PublicApiHarness, secret: string, cardId: string, ifMatch?: string) =>
      patchCard(harness, secret, cardId, { homeDeckId: "deck-chemistry" }, ifMatch),
  },
  {
    method: "DELETE",
    scope: "cards:delete",
    send: trashCard,
  },
] as const;

async function cardWriteFixture() {
  const harness = await harnesses.start();
  const alice = await harness.seedUser();
  createDeck(harness, alice, "deck-biology", "Biology");
  createDeck(harness, alice, "deck-chemistry", "Chemistry");
  const [cardId, siblingId] = await createSiblingCards(harness, alice, {
    noteId: "note-1",
    deckId: "deck-biology",
  });
  const reader = harness.mintToken(alice, ["cards:read"]).secret;
  return { harness, alice, cardId, siblingId, reader };
}

describe.each(CARD_WRITES)("$method /api/v1/cards/{id} conditions", ({ method, scope, send }) => {
  test("without If-Match, or with *, is 428 and nothing is written", async () => {
    const { harness, alice, cardId, reader } = await cardWriteFixture();
    const { secret } = harness.mintToken(alice, [scope]);
    const before = await readCard(harness, reader, cardId);

    for (const ifMatch of [undefined, "*", " "]) {
      const response = await send(harness, secret, cardId, ifMatch);
      expect(response.status).toBe(428);
      expect(await response.json()).toMatchObject({ code: "precondition_required" });
    }
    expect(await readCard(harness, reader, cardId)).toEqual(before);
  });

  test("a stale, weak, or malformed If-Match is 412 and nothing is written", async () => {
    const { harness, alice, cardId, siblingId, reader } = await cardWriteFixture();
    const { secret } = harness.mintToken(alice, [scope]);
    const stale = (await readCard(harness, reader, cardId)).etag;
    const moved = harness.actAs(alice).collection.executeBrowserBulkAction({
      action: "change_home_deck",
      mode: "cards",
      ids: [cardId],
      targetDeckId: "deck-biology",
    });
    if (!moved.ok) throw new Error(moved.error);
    const current = await readCard(harness, reader, cardId);
    expect(current.etag).not.toBe(stale);
    const sibling = (await readCard(harness, reader, siblingId)).etag;

    for (const ifMatch of [stale, `W/${current.etag}`, "not-an-etag", sibling]) {
      const response = await send(harness, secret, cardId, ifMatch);
      expect(response.status).toBe(412);
      expect(await response.json()).toMatchObject({ code: "precondition_failed" });
    }
    expect(await readCard(harness, reader, cardId)).toEqual(current);
  });

  test("a missing, trashed, or other User's Card is the shared 404", async () => {
    const { harness, alice, cardId, siblingId, reader } = await cardWriteFixture();
    const bob = await harness.seedUser();
    createDeck(harness, bob, "deck-bob", "Bob");
    const [bobCardId] = await createSiblingCards(harness, bob, {
      noteId: "note-bob",
      deckId: "deck-bob",
    });
    const bobReader = harness.mintToken(bob, ["cards:read"]).secret;
    const bobCard = await readCard(harness, bobReader, bobCardId);
    const trashedEtag = (await readCard(harness, reader, siblingId)).etag;
    const trashed = harness.actAs(alice).collection.trashCard({ cardId: siblingId });
    if (!trashed.ok) throw new Error(trashed.error);
    const { secret } = harness.mintToken(alice, [scope]);
    const notFound = await (await harness.request("/cards/card-missing", { token: reader })).text();

    for (const [target, etag] of [
      ["card-missing", bobCard.etag],
      [siblingId, trashedEtag],
      [bobCardId, bobCard.etag],
    ] as const) {
      const response = await send(harness, secret, target, etag);
      expect(response.status).toBe(404);
      expect(await response.text()).toBe(notFound);
    }
    expect(await readCard(harness, bobReader, bobCardId)).toEqual(bobCard);
    expect((await readCard(harness, reader, cardId)).status).toBe(200);
  });

  test("two writes from the same read: exactly one succeeds and the other is never applied", async () => {
    const { harness, alice, cardId, reader } = await cardWriteFixture();
    const { secret } = harness.mintToken(alice, [scope]);
    const { etag } = await readCard(harness, reader, cardId);

    const responses = await Promise.all([
      send(harness, secret, cardId, etag),
      send(harness, secret, cardId, etag),
    ]);

    // A losing PATCH finds a changed Card (412); a losing DELETE finds it already in Trash (404).
    expect(responses.map((response) => response.status).sort()).toEqual(
      method === "PATCH" ? [200, 412] : [204, 404],
    );
  });
});

describe("Card write scopes", () => {
  test("cards:write cannot trash a Card and cards:delete cannot patch one; neither checks the Card first", async () => {
    const { harness, alice, cardId, reader } = await cardWriteFixture();
    const before = await readCard(harness, reader, cardId);
    const writer = harness.mintToken(alice, ["cards:write", "notes:delete", "decks:delete"]);
    const deleter = harness.mintToken(alice, ["cards:delete", "notes:write", "decks:write"]);

    for (const target of [cardId, "card-missing"]) {
      const trash = await trashCard(harness, writer.secret, target, before.etag);
      expect(trash.status).toBe(403);
      expect(await trash.json()).toMatchObject({
        code: "insufficient_scope",
        requiredScopes: ["cards:delete"],
      });
      const patch = await patchCard(
        harness,
        deleter.secret,
        target,
        { homeDeckId: "deck-chemistry" },
        before.etag,
      );
      expect(patch.status).toBe(403);
      expect(await patch.json()).toMatchObject({
        code: "insufficient_scope",
        requiredScopes: ["cards:write"],
      });
    }
    expect(await readCard(harness, reader, cardId)).toEqual(before);
  });
});
