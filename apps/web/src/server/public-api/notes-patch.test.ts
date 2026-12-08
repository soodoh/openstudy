import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { createTestPngBytes } from "@openstudy/config/test-media-fixtures";
import type { BuiltInNoteTypeKind } from "@openstudy/domain";
import { createPublicApiHarnessTracker, type PublicApiHarness } from "./test-harness";

const harnesses = createPublicApiHarnessTracker("openstudy-public-api-note-patch-");

afterEach(() => {
  setSystemTime();
  harnesses.cleanup();
});

const CREATED_AT = "2026-03-04T05:06:07.000Z";
const PATCHED_AT = "2026-03-05T08:09:10.000Z";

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

async function uploadImage(harness: PublicApiHarness, userId: string, id: string): Promise<void> {
  const result = await harness.actAs(userId).collection.uploadMediaAsset({
    id,
    originalFilename: `${id}.png`,
    mimeType: "image/png",
    bytes: createTestPngBytes(8, 8),
  });
  if (!result.ok) throw new Error(result.error);
}

interface NoteBody {
  readonly id: string;
  readonly noteTypeId: string;
  readonly fields: Record<string, string>;
  readonly tags: string[];
  readonly cardIds: string[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

async function readNote(
  harness: PublicApiHarness,
  secret: string,
  noteId: string,
): Promise<{ readonly etag: string; readonly body: NoteBody }> {
  const response = await harness.request(`/notes/${noteId}`, { token: secret });
  expect(response.status).toBe(200);
  return {
    etag: response.headers.get("etag") ?? "",
    body: (await response.json()) as NoteBody,
  };
}

function patchNote(
  harness: PublicApiHarness,
  secret: string,
  noteId: string,
  body: unknown,
  ifMatch?: string,
): Promise<Response> {
  return harness.request(`/notes/${noteId}`, {
    method: "PATCH",
    token: secret,
    headers: {
      "content-type": "application/json",
      ...(ifMatch === undefined ? {} : { "if-match": ifMatch }),
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

/** A basic Note (one Card) owned by a fresh User, plus a PAT with `scopes`. */
async function basicNoteFixture(scopes: Parameters<PublicApiHarness["mintToken"]>[1]) {
  const harness = await harnesses.start();
  const alice = await harness.seedUser();
  const collection = collectionFixture(harness, alice);
  setSystemTime(new Date(CREATED_AT));
  const cardIds = await createNote(harness, alice, {
    id: "note-japan",
    noteTypeId: collection.noteTypeId("basic"),
    deckId: collection.defaultDeckId,
    fields: { Front: "Capital of Japan", Back: "Tokyo" },
    tags: ["geo::asia"],
  });
  setSystemTime();
  const { secret } = harness.mintToken(alice, scopes);
  const readSecret = harness.mintToken(alice, ["notes:read"]).secret;
  return { harness, alice, collection, cardIds, secret, readSecret };
}

describe("PATCH /api/v1/notes/{id}", () => {
  test("supplying only fields changes only those fields and returns the new projection and ETag", async () => {
    const { harness, secret, readSecret } = await basicNoteFixture(["notes:write"]);
    const before = await readNote(harness, readSecret, "note-japan");

    setSystemTime(new Date(PATCHED_AT));
    const response = await patchNote(
      harness,
      secret,
      "note-japan",
      { fields: { Back: "<b>Tokyo</b>" } },
      before.etag,
    );
    setSystemTime();

    expect(response.status).toBe(200);
    const body = (await response.json()) as NoteBody;
    expect(body).toEqual({
      ...before.body,
      fields: { Front: "Capital of Japan", Back: "<b>Tokyo</b>" },
      updatedAt: PATCHED_AT,
    });
    const etag = response.headers.get("etag");
    expect(etag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
    expect(etag).not.toBe(before.etag);
    expect(await readNote(harness, readSecret, "note-japan")).toEqual({ etag: etag ?? "", body });
  });

  test("supplying only Tags replaces the Tags and leaves the fields and Cards unchanged", async () => {
    const { harness, secret, readSecret } = await basicNoteFixture(["notes:write"]);
    const before = await readNote(harness, readSecret, "note-japan");

    const response = await patchNote(
      harness,
      secret,
      "note-japan",
      { tags: ["travel", "Capitals", "travel"] },
      before.etag,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as NoteBody;
    expect(body.tags).toEqual(["Capitals", "travel"]);
    expect(body.fields).toEqual(before.body.fields);
    expect(body.cardIds).toEqual(before.body.cardIds);
    expect(body.noteTypeId).toBe(before.body.noteTypeId);
  });

  test("a new Card generated by the edit is created in the Note's established Home Deck", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const collection = collectionFixture(harness, alice);
    const deck = harness
      .actAs(alice)
      .collection.createDeck({ id: "deck-biology", name: "Biology" });
    if (!deck.ok) throw new Error(deck.error);
    const [firstCard] = await createNote(harness, alice, {
      id: "note-cell",
      noteTypeId: collection.noteTypeId("cloze"),
      deckId: "deck-biology",
      fields: { Text: "The {{c1::mitochondrion}} makes ATP.", "Back Extra": "" },
    });
    const { secret } = harness.mintToken(alice, ["notes:write", "cards:read"]);
    const before = await readNote(harness, secret, "note-cell");

    const response = await patchNote(
      harness,
      secret,
      "note-cell",
      { fields: { Text: "The {{c1::mitochondrion}} makes {{c2::ATP}}." } },
      before.etag,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as NoteBody;
    expect(body.cardIds).toHaveLength(2);
    expect(body.cardIds[0]).toBe(firstCard as string);
    const newCard = await harness.request(`/cards/${body.cardIds[1]}`, { token: secret });
    expect(newCard.status).toBe(200);
    expect(await newCard.json()).toMatchObject({
      noteId: "note-cell",
      homeDeckId: "deck-biology",
      clozeOrdinal: 2,
    });
    expect(collection.defaultDeckId).not.toBe("deck-biology");
  });

  test("a missing If-Match is 428, and a stale, weak, or malformed one is 412; nothing is written", async () => {
    const { harness, alice, secret, readSecret } = await basicNoteFixture(["notes:write"]);
    const stale = await readNote(harness, readSecret, "note-japan");
    expect(
      harness.actAs(alice).collection.updateNote({ noteId: "note-japan", tags: ["moved"] }).ok,
    ).toBe(true);
    const current = await readNote(harness, readSecret, "note-japan");

    for (const ifMatch of [undefined, "*", " "]) {
      const response = await patchNote(harness, secret, "note-japan", { tags: [] }, ifMatch);
      expect(response.status).toBe(428);
      expect(await response.json()).toMatchObject({ code: "precondition_required" });
    }
    for (const ifMatch of [stale.etag, `W/${current.etag}`, "not-a-tag"]) {
      const response = await patchNote(harness, secret, "note-japan", { tags: [] }, ifMatch);
      expect(response.status).toBe(412);
      expect(await response.json()).toMatchObject({ code: "precondition_failed" });
    }
    expect(await readNote(harness, readSecret, "note-japan")).toEqual(current);
  });

  test("changing the Note Type, ID, or generated Cards is 422, as are unknown members and invalid values", async () => {
    const { harness, collection, secret, readSecret } = await basicNoteFixture(["notes:write"]);
    const before = await readNote(harness, readSecret, "note-japan");
    const tagRule = "Must be a Tag name; levels are separated by `::` and contain no spaces.";
    const cases: [unknown, { pointer: string; detail: string }[]][] = [
      [
        { noteTypeId: collection.noteTypeId("cloze"), fields: { Back: "x" } },
        [{ pointer: "/noteTypeId", detail: '"noteTypeId" is read-only.' }],
      ],
      [{ id: "note-other" }, [{ pointer: "/id", detail: '"id" is read-only.' }]],
      [{ cardIds: [] }, [{ pointer: "/cardIds", detail: '"cardIds" is read-only.' }]],
      [{ cards: [] }, [{ pointer: "/cards", detail: '"cards" is not a field of this request.' }]],
      [
        { fields: { Back: 42, "a/b": null } },
        [
          { pointer: "/fields/Back", detail: "Must be a string." },
          { pointer: "/fields/a~1b", detail: "Must be a string." },
        ],
      ],
      [
        { fields: { Extra: "x", Back: "y" } },
        [{ pointer: "/fields/Extra", detail: "Not a field of this Note's Note Type." }],
      ],
      [{ fields: {} }, [{ pointer: "/fields", detail: "Name at least one field." }]],
      [
        { fields: ["Front"] },
        [{ pointer: "/fields", detail: "Must be an object of field values keyed by field name." }],
      ],
      [{ tags: "bio" }, [{ pointer: "/tags", detail: "Must be an array of Tag names." }]],
      [
        { tags: ["ok", "has space", 3, ""] },
        ["/tags/1", "/tags/2", "/tags/3"].map((pointer) => ({ pointer, detail: tagRule })),
      ],
      [{}, [{ pointer: "", detail: "Provide at least one of fields, tags." }]],
      ["[]", [{ pointer: "", detail: "The request body must be a JSON object." }]],
      ["{not json", [{ pointer: "", detail: "The request body must be a JSON object." }]],
    ];

    for (const [body, errors] of cases) {
      const response = await patchNote(harness, secret, "note-japan", body, before.etag);
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ code: "validation_failed", errors });
    }
    expect(await readNote(harness, readSecret, "note-japan")).toEqual(before);
  });

  test("notes:write is required; notes:read, notes:delete, and cards:write are 403 and nothing is written", async () => {
    const { harness, alice, readSecret } = await basicNoteFixture(["notes:read"]);
    const before = await readNote(harness, readSecret, "note-japan");

    for (const scope of ["notes:read", "notes:delete", "cards:write"] as const) {
      const { secret } = harness.mintToken(alice, [scope]);
      const response = await patchNote(harness, secret, "note-japan", { tags: ["x"] }, before.etag);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        code: "insufficient_scope",
        requiredScopes: ["notes:write"],
      });
    }
    expect(await readNote(harness, readSecret, "note-japan")).toEqual(before);
  });

  test("a missing, foreign, or trashed Note is the shared 404", async () => {
    const { harness, alice, collection, secret } = await basicNoteFixture(["notes:write"]);
    await createNote(harness, alice, {
      id: "note-trashed",
      noteTypeId: collection.noteTypeId("basic"),
      deckId: collection.defaultDeckId,
      fields: { Front: "Old", Back: "Gone" },
    });
    expect(harness.actAs(alice).collection.trashNote({ noteId: "note-trashed" }).ok).toBe(true);
    const bob = await harness.seedUser();
    const bobCollection = collectionFixture(harness, bob);
    await createNote(harness, bob, {
      id: "note-bob",
      noteTypeId: bobCollection.noteTypeId("basic"),
      deckId: bobCollection.defaultDeckId,
      fields: { Front: "Bob", Back: "Note" },
    });
    const bobRead = harness.mintToken(bob, ["notes:read"]).secret;
    const bobNote = await readNote(harness, bobRead, "note-bob");
    const notFound = await (await harness.request("/notes/note-missing", { token: secret })).text();

    for (const noteId of ["note-missing", "note-bob", "note-trashed"]) {
      const response = await patchNote(harness, secret, noteId, { tags: ["x"] }, bobNote.etag);
      expect(response.status).toBe(404);
      expect(await response.text()).toBe(notFound);
    }
    expect(await readNote(harness, bobRead, "note-bob")).toEqual(bobNote);
  });

  test("a change between the client's read and its write is 412, not overwritten", async () => {
    const { harness, secret } = await basicNoteFixture(["notes:write"]);
    const { etag } = await readNote(harness, secret, "note-japan");

    // Two clients patch from the same read; their bodies are read concurrently, so both
    // pass every check outside the transaction before either writes.
    const responses = await Promise.all(
      ["Kyoto", "Osaka"].map((back) =>
        patchNote(harness, secret, "note-japan", { fields: { Back: back } }, etag),
      ),
    );

    expect(responses.map((response) => response.status).sort()).toEqual([200, 412]);
    const winner = responses.find((response) => response.status === 200);
    const winnerBody = (await winner?.json()) as NoteBody;
    const current = await readNote(harness, secret, "note-japan");
    expect(current.body).toEqual(winnerBody);
    expect(current.etag).toBe(winner?.headers.get("etag") ?? "");
  });

  test("adding a reference to a missing or another User's Media Asset is an identical 422 that writes nothing", async () => {
    const { harness, alice, secret, readSecret } = await basicNoteFixture(["notes:write"]);
    const bob = await harness.seedUser();
    await uploadImage(harness, alice, "asset-alice");
    await uploadImage(harness, bob, "asset-bob");
    const before = await readNote(harness, readSecret, "note-japan");

    const results = await Promise.all(
      ["asset-missing", "asset-bob"].map(async (assetId) => {
        const response = await patchNote(
          harness,
          secret,
          "note-japan",
          {
            fields: {
              Front: '<img src="openstudy-media://asset-alice">',
              Back: `Tokyo <img src="openstudy-media://${assetId}">`,
            },
          },
          before.etag,
        );
        return { status: response.status, text: (await response.text()).replaceAll(assetId, "") };
      }),
    );

    const [missing, foreign] = results;
    expect(missing?.status).toBe(422);
    expect(foreign).toEqual(missing as NonNullable<typeof foreign>);
    expect(JSON.parse(missing?.text ?? "{}")).toMatchObject({
      code: "validation_failed",
      errors: [
        {
          pointer: "/fields/Back",
          detail: "References a Media Asset that is not in this Collection.",
        },
      ],
    });
    expect(await readNote(harness, readSecret, "note-japan")).toEqual(before);
  });

  test("references to the Collection's Media Assets can be added and kept", async () => {
    const { harness, alice, secret } = await basicNoteFixture(["notes:write"]);
    await uploadImage(harness, alice, "asset-map");
    const before = await readNote(harness, secret, "note-japan");

    const added = await patchNote(
      harness,
      secret,
      "note-japan",
      { fields: { Back: 'Tokyo <img src="openstudy-media://asset-map">' } },
      before.etag,
    );
    expect(added.status).toBe(200);
    const kept = await patchNote(
      harness,
      secret,
      "note-japan",
      { fields: { Front: "Capital city of Japan" } },
      added.headers.get("etag") ?? "",
    );

    expect(kept.status).toBe(200);
    expect(((await kept.json()) as NoteBody).fields.Back).toContain("openstudy-media://asset-map");
  });

  test("a body over OPENSTUDY_MAX_API_BODY_BYTES is 413 and nothing is written", async () => {
    const harness = await harnesses.start({ OPENSTUDY_MAX_API_BODY_BYTES: "1024" });
    const alice = await harness.seedUser();
    const collection = collectionFixture(harness, alice);
    await createNote(harness, alice, {
      id: "note-japan",
      noteTypeId: collection.noteTypeId("basic"),
      deckId: collection.defaultDeckId,
      fields: { Front: "Capital of Japan", Back: "Tokyo" },
    });
    const { secret } = harness.mintToken(alice, ["notes:write"]);
    const before = await readNote(harness, secret, "note-japan");

    const response = await patchNote(
      harness,
      secret,
      "note-japan",
      { fields: { Back: "T".repeat(1100) } },
      before.etag,
    );

    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ code: "payload_too_large" });
    expect(await readNote(harness, secret, "note-japan")).toEqual(before);
  });
});

const CONFIRMATION_HEADER = "OpenStudy-Confirmation";
const ORPHAN_SCOPES = ["notes:write", "cards:delete"] as const;
const DROP_C2 = { fields: { Text: "The {{c1::mitochondrion}} makes ATP." }, tags: ["bio"] };

interface ConfirmationPreview {
  readonly code: string;
  readonly impact: { decks: string[]; notes: string[]; cards: string[] };
  readonly confirmationToken: string;
  readonly expiresAt: string;
  readonly etag: string;
}

interface CardState {
  readonly trashReason: string | null;
  readonly scheduling: unknown;
}

/** A cloze Note with one Card per cloze (`c1`, `c2`, …), owned by a fresh User. */
async function clozeNoteFixture(text = "The {{c1::mitochondrion}} makes {{c2::ATP}}.") {
  const harness = await harnesses.start();
  const alice = await harness.seedUser();
  const collection = collectionFixture(harness, alice);
  const cardIds = await createNote(harness, alice, {
    id: "note-cell",
    noteTypeId: collection.noteTypeId("cloze"),
    deckId: collection.defaultDeckId,
    fields: { Text: text, "Back Extra": "" },
    tags: ["bio"],
  });
  const { secret } = harness.mintToken(alice, [...ORPHAN_SCOPES]);
  /** Every Card of the Note, including trashed ones, by ID. */
  const cardState = (): Record<string, CardState | undefined> => {
    const detail = harness.actAs(alice).collection.getNoteDetail("note-cell");
    if (!detail.ok) throw new Error(detail.error);
    return Object.fromEntries(
      detail.data.cards.map((card) => [
        card.id,
        { trashReason: card.trashReason, scheduling: card.scheduling },
      ]),
    );
  };
  return { harness, alice, cardIds, secret, cardState };
}

function sendPatch(
  harness: PublicApiHarness,
  secret: string,
  body: unknown,
  headers: { ifMatch?: string; confirmation?: string },
): Promise<Response> {
  return harness.request("/notes/note-cell", {
    method: "PATCH",
    token: secret,
    headers: {
      "content-type": "application/json",
      ...(headers.ifMatch === undefined ? {} : { "if-match": headers.ifMatch }),
      ...(headers.confirmation === undefined
        ? {}
        : { [CONFIRMATION_HEADER]: headers.confirmation }),
    },
    body: JSON.stringify(body),
  });
}

async function previewOrphaning(
  harness: PublicApiHarness,
  secret: string,
  body: unknown,
  ifMatch: string,
): Promise<ConfirmationPreview> {
  const response = await sendPatch(harness, secret, body, { ifMatch });
  expect(response.status).toBe(409);
  return (await response.json()) as ConfirmationPreview;
}

describe("PATCH /api/v1/notes/{id}: edits that orphan Cards", () => {
  test("without cards:delete an orphaning edit is 403 and writes nothing", async () => {
    const { harness, alice, cardState } = await clozeNoteFixture();
    const { secret } = harness.mintToken(alice, ["notes:write"]);
    const before = await readNote(harness, secret, "note-cell");
    const cardsBefore = cardState();

    const response = await sendPatch(harness, secret, DROP_C2, { ifMatch: before.etag });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: "insufficient_scope",
      requiredScopes: ["cards:delete"],
    });
    expect(await readNote(harness, secret, "note-cell")).toEqual(before);
    expect(cardState()).toEqual(cardsBefore);
  });

  test("with cards:delete it is a 409 preview listing the Cards it would orphan, and writes nothing", async () => {
    const { harness, cardIds, secret, cardState } = await clozeNoteFixture();
    const before = await readNote(harness, secret, "note-cell");
    const cardsBefore = cardState();

    const preview = await previewOrphaning(harness, secret, DROP_C2, before.etag);

    expect(preview).toMatchObject({
      code: "confirmation_required",
      impact: { decks: [], notes: [], cards: [cardIds[1]] },
      confirmationToken: expect.any(String),
      etag: before.etag,
    });
    expect(await readNote(harness, secret, "note-cell")).toEqual(before);
    expect(cardState()).toEqual(cardsBefore);
  });

  test("confirming applies the edit and orphans exactly the previewed Cards with their Scheduling State; restoring the cloze reactivates them", async () => {
    const { harness, cardIds, secret, cardState } = await clozeNoteFixture(
      "The {{c1::mitochondrion}} makes {{c2::ATP}} from {{c3::glucose}}.",
    );
    const [c1, c2, c3] = cardIds as [string, string, string];
    const before = await readNote(harness, secret, "note-cell");
    const cardsBefore = cardState();
    const edit = { fields: { Text: "The {{c1::mitochondrion}} makes ATP from {{c3::glucose}}." } };
    const preview = await previewOrphaning(harness, secret, edit, before.etag);
    expect(preview.impact.cards).toEqual([c2]);

    const confirmed = await sendPatch(harness, secret, edit, {
      ifMatch: preview.etag,
      confirmation: preview.confirmationToken,
    });

    expect(confirmed.status).toBe(200);
    const body = (await confirmed.json()) as NoteBody;
    expect(body.fields.Text).toBe(edit.fields.Text);
    expect([...body.cardIds].sort()).toEqual([c1, c3].sort());
    expect(confirmed.headers.get("etag")).not.toBe(before.etag);
    expect(cardState()).toEqual({
      [c1]: cardsBefore[c1],
      [c2]: { scheduling: cardsBefore[c2]?.scheduling, trashReason: "orphan" },
      [c3]: cardsBefore[c3],
    });

    const restored = await sendPatch(
      harness,
      secret,
      { fields: before.body.fields },
      { ifMatch: confirmed.headers.get("etag") ?? "" },
    );
    expect(restored.status).toBe(200);
    expect([...((await restored.json()) as NoteBody).cardIds].sort()).toEqual([c1, c2, c3].sort());
    expect(cardState()).toEqual(cardsBefore);
  });

  test("a token is refused for a different patch body, and nothing is written", async () => {
    const { harness, secret, cardState } = await clozeNoteFixture();
    const before = await readNote(harness, secret, "note-cell");
    const cardsBefore = cardState();
    const preview = await previewOrphaning(harness, secret, DROP_C2, before.etag);

    for (const body of [
      { ...DROP_C2, tags: ["bio", "other"] },
      { fields: { Text: "The {{c1::mitochondrion}} makes {{c2::ATP}}!" } },
    ]) {
      const response = await sendPatch(harness, secret, body, {
        ifMatch: preview.etag,
        confirmation: preview.confirmationToken,
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: "confirmation_invalid" });
    }
    expect(await readNote(harness, secret, "note-cell")).toEqual(before);
    expect(cardState()).toEqual(cardsBefore);
  });

  test("a token is refused after the Note changed so the orphan set differs, and nothing more is written", async () => {
    const { harness, alice, secret } = await clozeNoteFixture(
      "The {{c1::mitochondrion}} makes {{c2::ATP}} from {{c3::glucose}}.",
    );
    const before = await readNote(harness, secret, "note-cell");
    const edit = { fields: { Text: "The {{c1::mitochondrion}} makes ATP from glucose." } };
    const preview = await previewOrphaning(harness, secret, edit, before.etag);
    expect(preview.impact.cards).toHaveLength(2);
    const dropC3 = harness.actAs(alice).collection.updateNote({
      noteId: "note-cell",
      fields: {
        Text: "The {{c1::mitochondrion}} makes {{c2::ATP}} from glucose.",
        "Back Extra": "",
      },
      confirmOrphanCards: true,
    });
    expect(dropC3.ok).toBe(true);
    const changed = await readNote(harness, secret, "note-cell");

    const stale = await sendPatch(harness, secret, edit, {
      ifMatch: preview.etag,
      confirmation: preview.confirmationToken,
    });
    expect(stale.status).toBe(412);
    const refetched = await sendPatch(harness, secret, edit, {
      ifMatch: changed.etag,
      confirmation: preview.confirmationToken,
    });
    expect(refetched.status).toBe(409);
    expect(await refetched.json()).toMatchObject({ code: "confirmation_invalid" });
    expect(await readNote(harness, secret, "note-cell")).toEqual(changed);
  });

  test("confirming without If-Match is 428, and a used token cannot confirm again", async () => {
    const { harness, secret } = await clozeNoteFixture();
    const before = await readNote(harness, secret, "note-cell");
    const preview = await previewOrphaning(harness, secret, DROP_C2, before.etag);

    const missing = await sendPatch(harness, secret, DROP_C2, {
      confirmation: preview.confirmationToken,
    });
    expect(missing.status).toBe(428);
    expect(await readNote(harness, secret, "note-cell")).toEqual(before);

    const confirmed = await sendPatch(harness, secret, DROP_C2, {
      ifMatch: preview.etag,
      confirmation: preview.confirmationToken,
    });
    expect(confirmed.status).toBe(200);
    const after = await readNote(harness, secret, "note-cell");
    const replay = await sendPatch(harness, secret, DROP_C2, {
      ifMatch: after.etag,
      confirmation: preview.confirmationToken,
    });
    expect(replay.status).toBe(409);
    expect(await replay.json()).toMatchObject({ code: "confirmation_invalid" });
    expect(await readNote(harness, secret, "note-cell")).toEqual(after);
  });

  test("two concurrent confirmations with one token apply the edit once", async () => {
    const { harness, cardIds, secret } = await clozeNoteFixture();
    const before = await readNote(harness, secret, "note-cell");
    const preview = await previewOrphaning(harness, secret, DROP_C2, before.etag);

    const responses = await Promise.all(
      [0, 1].map(() =>
        sendPatch(harness, secret, DROP_C2, {
          ifMatch: preview.etag,
          confirmation: preview.confirmationToken,
        }),
      ),
    );

    expect(responses.map((response) => response.status).sort()).toEqual([200, 412]);
    expect((await readNote(harness, secret, "note-cell")).body.cardIds).toEqual(
      cardIds.slice(0, 1),
    );
  });

  test("an edit that orphans nothing needs no confirmation, even with cards:delete", async () => {
    const { harness, secret } = await clozeNoteFixture();
    const before = await readNote(harness, secret, "note-cell");

    const response = await sendPatch(
      harness,
      secret,
      { fields: { "Back Extra": "Cell biology" } },
      { ifMatch: before.etag },
    );

    expect(response.status).toBe(200);
    expect(((await response.json()) as NoteBody).cardIds).toEqual(before.body.cardIds);
  });
});
