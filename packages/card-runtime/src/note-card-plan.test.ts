import { describe, expect, test } from "bun:test";
import {
  type ActiveDeckSet,
  type Card,
  CLOZE_BUILTIN_NOTE_TYPE,
  type NoteType,
  STANDARD_BUILTIN_NOTE_TYPES,
} from "@openstudy/domain";
import { planNoteCards } from "./index";

function noteType(
  spec: (typeof STANDARD_BUILTIN_NOTE_TYPES)[number] | typeof CLOZE_BUILTIN_NOTE_TYPE,
) {
  const id = `nt_${spec.builtInKind}`;
  return {
    id,
    collectionId: "col",
    name: spec.name,
    kind: spec.builtInKind === "cloze" ? "cloze" : "standard",
    builtInKind: spec.builtInKind,
    css: spec.css,
    fields: spec.fields.map((field, ordinal) => ({
      id: `${id}_f_${ordinal}`,
      name: field.name,
      kind: field.kind,
      ordinal,
      sticky: field.sticky,
      rtl: field.rtl,
    })),
    cardTemplates: spec.cardTemplates.map((template, ordinal) => ({
      id: `${id}_tpl_${ordinal}`,
      noteTypeId: id,
      name: template.name,
      ordinal,
      frontTemplate: template.frontTemplate,
      backTemplate: template.backTemplate,
      deckOverrideId: null,
    })),
    createdAt: 0,
    updatedAt: 0,
  } as NoteType;
}

const cloze = noteType(CLOZE_BUILTIN_NOTE_TYPE);
const basic = (() => {
  const spec = STANDARD_BUILTIN_NOTE_TYPES.find(({ builtInKind }) => builtInKind === "basic");
  if (!spec) throw new Error("No Basic Note Type");
  return noteType(spec);
})();

type ExistingCard = Pick<Card, "id" | "generationKey" | "deckId" | "trashedAt" | "trashReason">;

function card(
  id: string,
  generationKey: string,
  deckId: string,
  trashReason: Card["trashReason"] = null,
): ExistingCard {
  return { id, generationKey, deckId, trashedAt: trashReason ? 5 : null, trashReason };
}

function decks(active: readonly string[], defaultDeckId: string | null = null): ActiveDeckSet {
  return { activeIds: new Set(active), defaultDeckId };
}

describe("planNoteCards", () => {
  test("creates Cards in an active template Deck override, else in the preferred Deck", () => {
    const withOverride = (deckOverrideId: string) =>
      ({
        ...basic,
        cardTemplates: basic.cardTemplates.map((template) => ({ ...template, deckOverrideId })),
      }) as NoteType;
    const input = {
      noteId: "n",
      fields: { Front: "Cell", Back: "Unit" },
      existingCards: [],
      noteActive: true,
      decks: decks(["editor", "override", "default"], "default"),
      preferredDeckId: "editor",
    };
    expect(
      planNoteCards({ ...input, noteType: withOverride("override") }).create.map(
        ({ deckId }) => deckId,
      ),
    ).toEqual(["override"]);
    expect(
      planNoteCards({ ...input, noteType: withOverride("trashed") }).create.map(
        ({ deckId }) => deckId,
      ),
    ).toEqual(["editor"]);
  });

  test("orphans a removed cloze with its confirmation impact", () => {
    const plan = planNoteCards({
      noteId: "n",
      noteType: cloze,
      fields: { Text: "{{c1::one}}", "Back Extra": "" },
      existingCards: [card("a", "c1", "bio"), card("b", "c2", "bio")],
      noteActive: true,
      decks: decks(["bio"], "bio"),
    });
    expect(plan.orphan.map(({ id }) => id)).toEqual(["b"]);
    expect(plan.restore).toEqual([]);
    expect(plan.create).toEqual([]);
    expect(plan.transitions).toEqual([
      { id: "b", generationKey: "c2", deckId: "bio", trashed: true, trashReason: "orphan" },
    ]);
    expect(plan.orphanConfirmation).toEqual({
      kind: "orphan_cards_confirmation_required",
      affectedCount: 1,
      affectedCards: [
        { cardId: "b", noteId: "n", generationKey: "c2", templateName: "Cloze 2", deckId: "bio" },
      ],
    });
  });

  test("restores a returning cloze into its Home Deck, else the preferred, Sibling, or fallback Deck", () => {
    const restoredDeck = (active: readonly string[], preferredDeckId?: string) =>
      planNoteCards({
        noteId: "n",
        noteType: cloze,
        fields: { Text: "{{c1::one}} {{c2::two}}", "Back Extra": "" },
        existingCards: [card("a", "c1", "sibling"), card("b", "c2", "home", "orphan")],
        noteActive: true,
        decks: decks(active, "default"),
        ...(preferredDeckId ? { preferredDeckId } : {}),
      }).restore.map(({ deckId }) => deckId);
    expect(restoredDeck(["home", "editor", "sibling", "default"], "editor")).toEqual(["home"]);
    expect(restoredDeck(["editor", "sibling", "default"], "editor")).toEqual(["editor"]);
    expect(restoredDeck(["sibling", "default"], "editor")).toEqual(["sibling"]);
    expect(restoredDeck(["default"])).toEqual(["default"]);
    expect(restoredDeck([])).toEqual([null]);
  });

  test("orders transitions as orphans, then restores", () => {
    const plan = planNoteCards({
      noteId: "n",
      noteType: cloze,
      fields: { Text: "{{c2::two}} {{c3::three}}", "Back Extra": "" },
      existingCards: [card("a", "c1", "bio"), card("b", "c2", "bio", "orphan")],
      noteActive: true,
      decks: decks(["bio"], "bio"),
      preferredDeckId: "bio",
    });
    expect(plan.transitions).toEqual([
      { id: "a", generationKey: "c1", deckId: "bio", trashed: true, trashReason: "orphan" },
      { id: "b", generationKey: "c2", deckId: "bio", trashed: false, trashReason: null },
    ]);
    expect(plan.create.map(({ spec, deckId }) => [spec.generationKey, deckId])).toEqual([
      ["c3", "bio"],
    ]);
  });

  test("only orphans while the Note is in Trash", () => {
    const plan = planNoteCards({
      noteId: "n",
      noteType: cloze,
      fields: { Text: "{{c2::two}} {{c3::three}}", "Back Extra": "" },
      existingCards: [card("a", "c1", "bio"), card("b", "c2", "bio", "orphan")],
      noteActive: false,
      decks: decks(["bio"], "bio"),
    });
    expect(plan.orphan.map(({ id }) => id)).toEqual(["a"]);
    expect(plan.restore).toEqual([]);
    expect(plan.create).toEqual([]);
    expect(plan.transitions.map(({ id }) => id)).toEqual(["a"]);
  });

  test("leaves the Home Deck unresolved when no Deck is active", () => {
    const plan = planNoteCards({
      noteId: "n",
      noteType: basic,
      fields: { Front: "Cell", Back: "" },
      existingCards: [],
      noteActive: true,
      decks: decks([]),
      preferredDeckId: "gone",
    });
    expect(plan.create.map(({ deckId }) => deckId)).toEqual([null]);
    expect(plan.orphanConfirmation).toBeNull();
  });
});
