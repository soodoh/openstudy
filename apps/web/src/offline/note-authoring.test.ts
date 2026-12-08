import { describe, expect, test } from "bun:test";
import type { Card, Collection, CollectionSnapshot, Deck, Note, NoteType } from "@openstudy/domain";
import {
  type OfflineAuthorInput,
  prepareOfflineNoteAuthoring,
  prepareOfflineNoteConversion,
} from "./note-authoring";

const collectionId = "collection";
const base = { collectionId, createdAt: 1, updatedAt: 1 };

function field(
  name: string,
  ordinal: number,
  kind: NoteType["fields"][number]["kind"] = "rich_text",
) {
  return { id: `${name}-${ordinal}`, name, kind, ordinal, sticky: false, rtl: false };
}

function template(noteTypeId: string, ordinal: number, frontTemplate: string) {
  return {
    id: `${noteTypeId}_tpl_${ordinal}`,
    noteTypeId,
    name: `Card ${ordinal + 1}`,
    ordinal,
    frontTemplate,
    backTemplate: "{{FrontSide}}<hr id=answer>{{Back}}",
    deckOverrideId: null,
  };
}

function noteType(
  id: string,
  kind: NoteType["kind"],
  fields: NoteType["fields"],
  templates: readonly string[],
): NoteType {
  return {
    ...base,
    id,
    name: id,
    kind,
    builtInKind: null,
    css: "",
    fields,
    cardTemplates: templates.map((front, ordinal) => template(id, ordinal, front)),
  } as NoteType;
}

const basic = noteType("basic", "standard", [field("Front", 0), field("Back", 1)], ["{{Front}}"]);
const reversed = noteType(
  "reversed",
  "standard",
  [field("Front", 0), field("Back", 1)],
  ["{{Front}}", "{{Back}}"],
);
const cloze = noteType(
  "cloze",
  "cloze",
  [field("Text", 0, "cloze_text"), field("Back Extra", 1)],
  ["{{cloze:Text}}"],
);
const occlusion = noteType(
  "occlusion",
  "image_occlusion",
  [field("Occlusion", 0, "image_occlusion"), field("Header", 1)],
  ["{{Occlusion}}"],
);
const programmable = noteType("programmable", "programmable", [field("Front", 0)], ["{{Front}}"]);

function deck(id: string, trashedAt: number | null = null): Deck {
  return {
    ...base,
    id,
    parentDeckId: null,
    name: id,
    presetId: "preset",
    isDefault: id === "default",
    overrides: {},
    trashedAt,
  };
}

function note(
  id: string,
  noteTypeId: string,
  fields: Record<string, string>,
  trashedAt = null as number | null,
): Note {
  return { ...base, id, noteTypeId, fields, sortFieldNormalized: "", tags: [], trashedAt };
}

function card(id: string, noteId: string, generationKey: string, deckId: string): Card {
  return {
    ...base,
    id,
    noteId,
    generationKey,
    deckId,
    scheduling: {} as Card["scheduling"],
    trashedAt: null,
    trashReason: null,
  };
}

const snapshot: CollectionSnapshot = {
  version: 1,
  instanceOrigin: "https://openstudy.test",
  cursor: { collectionId, revision: 10, syncEpoch: "epoch" },
  collection: { id: collectionId, userId: "learner" } as Collection,
  decks: [deck("default"), deck("bio"), deck("old", 5)],
  deckPresets: [],
  filteredDecks: [],
  noteTypes: [basic, reversed, cloze, occlusion, programmable],
  notes: [
    note("n-cloze", "cloze", { Text: "{{c1::one}} {{c2::two}}", "Back Extra": "" }),
    note("n-reversed", "reversed", { Front: "Cell", Back: "Unit" }),
    note("n-basic", "basic", { Front: "Cell", Back: "Unit" }),
    note("n-trashed", "basic", { Front: "Gone", Back: "" }, 5),
  ],
  cards: [
    card("c1", "n-cloze", "c1", "bio"),
    card("c2", "n-cloze", "c2", "bio"),
    card("r0", "n-reversed", "reversed_tpl_0", "bio"),
    card("r1", "n-reversed", "reversed_tpl_1", "bio"),
    card("b0", "n-basic", "basic_tpl_0", "bio"),
  ],
  tags: [],
  mediaAssets: [],
};

function author(overrides: Partial<OfflineAuthorInput>): OfflineAuthorInput {
  return {
    noteTypeId: "basic",
    deckId: "default",
    fields: { Front: "Cell", Back: "Unit" },
    tags: [],
    confirmOrphanCards: false,
    ...overrides,
  };
}

describe("prepareOfflineNoteAuthoring", () => {
  test("is unavailable for an unknown or non-authorable Note Type, an inactive Deck, or a changed Note", () => {
    expect(prepareOfflineNoteAuthoring(snapshot, author({ noteTypeId: "gone" }))).toBeNull();
    expect(
      prepareOfflineNoteAuthoring(snapshot, author({ noteTypeId: "programmable" })),
    ).toBeNull();
    expect(prepareOfflineNoteAuthoring(snapshot, author({ deckId: "old" }))).toBeNull();
    expect(prepareOfflineNoteAuthoring(snapshot, author({ noteId: "n-trashed" }))).toBeNull();
    expect(
      prepareOfflineNoteAuthoring(snapshot, author({ noteId: "n-cloze", noteTypeId: "basic" })),
    ).toBeNull();
    expect(
      prepareOfflineNoteAuthoring(snapshot, author({ fields: { Front: "", Back: "" } })),
    ).toBeNull();
  });

  test("rejects an invalid Image Occlusion payload", () => {
    expect(
      prepareOfflineNoteAuthoring(
        snapshot,
        author({ noteTypeId: "occlusion", fields: { Occlusion: "not json", Header: "" } }),
      ),
    ).toMatchObject({ status: "invalid" });
  });

  test("plans a new Note's Cards in the editor Deck", () => {
    const prepared = prepareOfflineNoteAuthoring(snapshot, author({}));
    if (prepared?.status !== "planned") throw new Error("Expected a plan");
    expect(prepared.cardCount).toBe(1);
    expect(prepared.payload).toMatchObject({
      noteTypeId: "basic",
      fields: { Front: "Cell", Back: "Unit" },
      cards: [{ generationKey: "basic_tpl_0", deckId: "default" }],
      transitions: [],
      intent: { kind: "create", deckId: "default" },
    });
  });

  test("asks before orphaning a Card, then plans the orphan and the new cloze", () => {
    const input = author({
      noteId: "n-cloze",
      noteTypeId: "cloze",
      deckId: "default",
      fields: { Text: "{{c1::one}} {{c3::three}}", "Back Extra": "" },
    });
    expect(prepareOfflineNoteAuthoring(snapshot, input)).toEqual({
      status: "orphan_confirmation_required",
      impact: {
        kind: "orphan_cards_confirmation_required",
        affectedCount: 1,
        affectedCards: [
          {
            cardId: "c2",
            noteId: "n-cloze",
            generationKey: "c2",
            templateName: "Card 1 2",
            deckId: "bio",
          },
        ],
      },
    });
    const prepared = prepareOfflineNoteAuthoring(snapshot, { ...input, confirmOrphanCards: true });
    if (prepared?.status !== "planned") throw new Error("Expected a plan");
    expect(prepared.cardCount).toBe(2);
    expect(prepared.payload).toMatchObject({
      id: "n-cloze",
      cards: [{ generationKey: "c3", deckId: "default" }],
      transitions: [
        { id: "c2", generationKey: "c2", deckId: "bio", trashed: true, trashReason: "orphan" },
      ],
      intent: { kind: "update", deckId: "default" },
    });
  });
});

describe("prepareOfflineNoteConversion", () => {
  const identity = { Front: "Front", Back: "Back" };

  test("is invalid for the same Note Type", () => {
    expect(
      prepareOfflineNoteConversion(snapshot, {
        noteId: "n-basic",
        targetNoteTypeId: "basic",
        fieldMapping: identity,
        templateMapping: {},
        confirmOrphanCards: false,
      }),
    ).toMatchObject({ status: "invalid" });
  });

  test("asks before orphaning a Card, then plans the migration and the orphan", () => {
    const input = {
      noteId: "n-reversed",
      targetNoteTypeId: "basic",
      fieldMapping: identity,
      templateMapping: { reversed_tpl_0: "basic_tpl_0", reversed_tpl_1: null },
      confirmOrphanCards: false,
    };
    expect(prepareOfflineNoteConversion(snapshot, input)).toMatchObject({
      status: "orphan_confirmation_required",
      impact: { affectedCount: 1, affectedCards: [{ cardId: "r1" }] },
    });
    const prepared = prepareOfflineNoteConversion(snapshot, { ...input, confirmOrphanCards: true });
    if (prepared.status !== "planned") throw new Error("Expected a plan");
    expect(prepared.cardCount).toBe(1);
    expect(prepared.payload.cards).toEqual([]);
    expect(prepared.payload.transitions).toEqual([
      { id: "r0", generationKey: "basic_tpl_0", deckId: "bio", trashed: false, trashReason: null },
      {
        id: "r1",
        generationKey: "reversed_tpl_1",
        deckId: "bio",
        trashed: true,
        trashReason: "orphan",
      },
    ]);
  });

  test("creates a new Card in a Sibling's Home Deck", () => {
    const prepared = prepareOfflineNoteConversion(snapshot, {
      noteId: "n-basic",
      targetNoteTypeId: "reversed",
      fieldMapping: identity,
      templateMapping: { basic_tpl_0: "reversed_tpl_0" },
      confirmOrphanCards: false,
    });
    if (prepared.status !== "planned") throw new Error("Expected a plan");
    expect(prepared.cardCount).toBe(2);
    expect(prepared.payload.cards).toMatchObject([
      { generationKey: "reversed_tpl_1", deckId: "bio" },
    ]);
    expect(prepared.payload.transitions).toEqual([
      {
        id: "b0",
        generationKey: "reversed_tpl_0",
        deckId: "bio",
        trashed: false,
        trashReason: null,
      },
    ]);
  });
});
