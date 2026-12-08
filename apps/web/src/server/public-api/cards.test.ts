import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { createTestPngBytes } from "@openstudy/config/test-media-fixtures";
import { type NoteType, serializeImageOcclusionPayload } from "@openstudy/domain";
import { createPublicApiHarnessTracker, type PublicApiHarness } from "./test-harness";

const harnesses = createPublicApiHarnessTracker("openstudy-public-api-cards-");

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

function builtInNoteType(
  harness: PublicApiHarness,
  userId: string,
  kind: NonNullable<NoteType["builtInKind"]>,
): NoteType {
  const noteType = overview(harness, userId).noteTypes.find((nt) => nt.builtInKind === kind);
  if (!noteType) throw new Error(`No built-in ${kind} Note Type`);
  return noteType;
}

function createDeck(harness: PublicApiHarness, userId: string, id: string, name = id): void {
  const result = harness.actAs(userId).collection.createDeck({ id, name });
  if (!result.ok) throw new Error(result.error);
}

async function createNote(
  harness: PublicApiHarness,
  userId: string,
  input: { id: string; noteTypeId: string; deckId: string; fields: Record<string, string> },
): Promise<{ id: string; generationKey: string; deckId: string }[]> {
  const result = await harness.actAs(userId).collection.createStandardNote({ ...input, tags: [] });
  if (!result.ok) throw new Error(result.error);
  return result.data.generatedCards.map((card) => ({
    id: card.id,
    generationKey: card.generationKey,
    deckId: card.deckId,
  }));
}

async function createBasicReversedNote(
  harness: PublicApiHarness,
  userId: string,
  input: { id: string; deckId: string; front?: string },
) {
  const noteType = builtInNoteType(harness, userId, "basic_reversed");
  const cards = await createNote(harness, userId, {
    id: input.id,
    noteTypeId: noteType.id,
    deckId: input.deckId,
    fields: { Front: input.front ?? "Mitochondria", Back: "Powerhouse" },
  });
  return { noteType, cards };
}

describe("GET /api/v1/cards/{id}", () => {
  test("returns a standard Card's projection with its Card Template and a strong ETag", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, "deck-biology", "Biology");
    setSystemTime(new Date(CREATED_AT));
    const { noteType, cards } = await createBasicReversedNote(harness, alice, {
      id: "note-1",
      deckId: "deck-biology",
    });
    setSystemTime();
    const reverseTemplate = [...noteType.cardTemplates].sort((a, b) => a.ordinal - b.ordinal)[1];
    const reverseCard = cards.find((card) => card.generationKey === reverseTemplate?.id);
    if (!reverseTemplate || !reverseCard) throw new Error("Expected a reverse Card");
    const { secret } = harness.mintToken(alice, ["cards:read"]);

    const response = await harness.request(`/cards/${reverseCard.id}`, { token: secret });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("etag")).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
    expect(await response.json()).toEqual({
      id: reverseCard.id,
      noteId: "note-1",
      homeDeckId: "deck-biology",
      cardTemplateId: reverseTemplate.id,
      clozeOrdinal: null,
      occlusionGroupId: null,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    });
  });

  test("a cloze Card reports its cloze ordinal and the Note Type's first Card Template", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, "deck-biology", "Biology");
    const cloze = builtInNoteType(harness, alice, "cloze");
    const textField = cloze.fields.find((field) => field.kind === "cloze_text");
    const firstTemplate = [...cloze.cardTemplates].sort((a, b) => a.ordinal - b.ordinal)[0];
    if (!textField || !firstTemplate) throw new Error("Unexpected cloze Note Type");
    const cards = await createNote(harness, alice, {
      id: "note-cloze",
      noteTypeId: cloze.id,
      deckId: "deck-biology",
      fields: { [textField.name]: "{{c1::ATP}} is made by {{c2::mitochondria}}" },
    });
    const second = cards.find((card) => card.generationKey === "c2");
    if (!second) throw new Error("Expected a c2 Card");
    const { secret } = harness.mintToken(alice, ["cards:read"]);

    const response = await harness.request(`/cards/${second.id}`, { token: secret });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      id: second.id,
      noteId: "note-cloze",
      cardTemplateId: firstTemplate.id,
      clozeOrdinal: 2,
      occlusionGroupId: null,
    });
  });

  test("an Image Occlusion Card reports its Occlusion Group", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, "deck-anatomy", "Anatomy");
    const io = builtInNoteType(harness, alice, "image_occlusion");
    const occlusionField = io.fields.find((field) => field.kind === "image_occlusion");
    const firstTemplate = [...io.cardTemplates].sort((a, b) => a.ordinal - b.ordinal)[0];
    if (!occlusionField || !firstTemplate) throw new Error("Unexpected Image Occlusion Note Type");
    const upload = await harness.actAs(alice).collection.uploadMediaAsset({
      id: "asset-heart",
      originalFilename: "heart.png",
      mimeType: "image/png",
      bytes: createTestPngBytes(8, 8),
    });
    if (!upload.ok) throw new Error(upload.error);
    const cards = await createNote(harness, alice, {
      id: "note-io",
      noteTypeId: io.id,
      deckId: "deck-anatomy",
      fields: {
        [occlusionField.name]: serializeImageOcclusionPayload({
          imageAssetId: "asset-heart",
          naturalWidth: 1000,
          naturalHeight: 500,
          revealMode: "hide-all-guess-one",
          shapes: [
            {
              id: "s-1",
              groupId: "grp-aorta",
              kind: "rect",
              x: 0.1,
              y: 0.2,
              width: 0.2,
              height: 0.2,
            },
          ],
        }),
      },
    });
    const card = cards[0];
    if (!card) throw new Error("Expected an Image Occlusion Card");
    const { secret } = harness.mintToken(alice, ["cards:read"]);

    const response = await harness.request(`/cards/${card.id}`, { token: secret });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      noteId: "note-io",
      homeDeckId: "deck-anatomy",
      cardTemplateId: firstTemplate.id,
      clozeOrdinal: null,
      occlusionGroupId: "grp-aorta",
    });
  });

  test("the ETag is stable across reads and changes when the Card's Home Deck changes", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, "deck-biology", "Biology");
    createDeck(harness, alice, "deck-chemistry", "Chemistry");
    const { cards } = await createBasicReversedNote(harness, alice, {
      id: "note-1",
      deckId: "deck-biology",
    });
    const cardId = cards[0]?.id as string;
    const { secret } = harness.mintToken(alice, ["cards:read"]);
    const read = async () => {
      const response = await harness.request(`/cards/${cardId}`, { token: secret });
      expect(response.status).toBe(200);
      return { etag: response.headers.get("etag"), body: await response.json() };
    };

    const first = await read();
    expect((await read()).etag).toBe(first.etag);

    const moved = harness.actAs(alice).collection.executeBrowserBulkAction({
      action: "change_home_deck",
      mode: "cards",
      ids: [cardId],
      targetDeckId: "deck-chemistry",
    });
    expect(moved.ok).toBe(true);
    const after = await read();
    expect(after.body).toMatchObject({ homeDeckId: "deck-chemistry" });
    expect(after.etag).not.toBe(first.etag);
  });

  test("a Card pulled into a Filtered Deck still reports its Home Deck", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, "deck-biology", "Biology");
    const { cards } = await createBasicReversedNote(harness, alice, {
      id: "note-1",
      deckId: "deck-biology",
    });
    const filtered = harness.actAs(alice).collection.createFilteredDeck({
      id: "filtered-cram",
      name: "Cram",
      filters: [{ search: "deck:Biology", limit: 10, order: "order_added" }],
      reschedule: false,
    });
    if (!filtered.ok) throw new Error(filtered.error);
    expect(filtered.data.pulledCount).toBe(cards.length);
    const { secret } = harness.mintToken(alice, ["cards:read"]);

    for (const card of cards) {
      const response = await harness.request(`/cards/${card.id}`, { token: secret });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ homeDeckId: "deck-biology" });
    }
  });

  test("a missing, trashed, Orphaned, trashed-Note, or other User's Card returns one identical 404", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const bob = await harness.seedUser();
    createDeck(harness, alice, "deck-alice", "Biology");
    createDeck(harness, bob, "deck-bob", "Chemistry");
    const trashedCard = (
      await createBasicReversedNote(harness, alice, { id: "n-1", deckId: "deck-alice" })
    ).cards[0]?.id as string;
    expect(harness.actAs(alice).collection.trashCard({ cardId: trashedCard }).ok).toBe(true);
    const ofTrashedNote = (
      await createBasicReversedNote(harness, alice, { id: "n-2", deckId: "deck-alice" })
    ).cards[0]?.id as string;
    expect(harness.actAs(alice).collection.trashNote({ noteId: "n-2" }).ok).toBe(true);
    const cloze = builtInNoteType(harness, alice, "cloze");
    const textField = cloze.fields.find((field) => field.kind === "cloze_text")?.name as string;
    const clozeCards = await createNote(harness, alice, {
      id: "n-3",
      noteTypeId: cloze.id,
      deckId: "deck-alice",
      fields: { [textField]: "{{c1::ATP}} and {{c2::ADP}}" },
    });
    const orphaned = clozeCards.find((card) => card.generationKey === "c2")?.id as string;
    const orphaning = harness.actAs(alice).collection.updateNote({
      noteId: "n-3",
      fields: { [textField]: "{{c1::ATP}} only" },
      confirmOrphanCards: true,
    });
    expect(orphaning.ok).toBe(true);
    const bobCard = (
      await createBasicReversedNote(harness, bob, { id: "n-bob", deckId: "deck-bob" })
    ).cards[0]?.id as string;
    const { secret } = harness.mintToken(alice, ["cards:read"]);

    const responses = await Promise.all(
      ["card-missing", trashedCard, ofTrashedNote, orphaned, bobCard].map((id) =>
        harness.request(`/cards/${encodeURIComponent(id)}`, { token: secret }),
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
    expect(rest).toHaveLength(4);
    expect(first).toMatchObject({
      status: 404,
      contentType: "application/problem+json",
      etag: null,
    });
    expect(JSON.parse(first?.body ?? "{}")).toMatchObject({ code: "not_found", status: 404 });
    for (const snapshot of rest) expect(snapshot).toEqual(first as typeof snapshot);
  });

  test("requires cards:read before looking the Card up", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    createDeck(harness, alice, "deck-biology", "Biology");
    const { cards } = await createBasicReversedNote(harness, alice, {
      id: "note-1",
      deckId: "deck-biology",
    });
    const { secret } = harness.mintToken(alice, ["decks:read", "notes:read"]);

    const existing = await harness.request(`/cards/${cards[0]?.id}`, { token: secret });
    const missing = await harness.request("/cards/card-missing", { token: secret });

    expect(existing.status).toBe(403);
    expect(await existing.json()).toMatchObject({
      code: "insufficient_scope",
      requiredScopes: ["cards:read"],
    });
    expect(missing.status).toBe(403);
  });

  test.each([["cards:write"], ["cards:delete"]] as const)(
    "%s also grants reading a Card",
    async (scope) => {
      const harness = await harnesses.start();
      const alice = await harness.seedUser();
      createDeck(harness, alice, "deck-biology", "Biology");
      const { cards } = await createBasicReversedNote(harness, alice, {
        id: "note-1",
        deckId: "deck-biology",
      });
      const { secret } = harness.mintToken(alice, [scope]);

      const response = await harness.request(`/cards/${cards[0]?.id}`, { token: secret });

      expect(response.status).toBe(200);
    },
  );
});
