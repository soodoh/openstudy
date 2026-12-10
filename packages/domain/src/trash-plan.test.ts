import { describe, expect, test } from "bun:test";
import {
  applyTrashPatchToMaps,
  type Card,
  type CardTrashReason,
  type Deck,
  type Note,
  planTrashChange,
  type TrashChange,
  type TrashPlan,
  trashChangeTarget,
  trashRowsFromMaps,
} from "./index";

const NOW = 1_000;
const EARLIER = 500;

function deck(
  id: string,
  parentDeckId: string | null,
  trashedAt: number | null = null,
  isDefault = false,
): Deck {
  return {
    id,
    collectionId: "c",
    parentDeckId,
    name: id,
    presetId: "p",
    isDefault,
    overrides: {} as Deck["overrides"],
    trashedAt,
    createdAt: 0,
    updatedAt: 0,
  };
}

function note(id: string, trashedAt: number | null = null): Note {
  return {
    id,
    collectionId: "c",
    noteTypeId: "t",
    fields: {},
    sortFieldNormalized: "",
    tags: [],
    trashedAt,
    createdAt: 0,
    updatedAt: 0,
  };
}

function card(
  id: string,
  noteId: string,
  deckId: string,
  trashReason: CardTrashReason | null = null,
): Card {
  return {
    id,
    collectionId: "c",
    noteId,
    generationKey: id,
    deckId,
    scheduling: {} as Card["scheduling"],
    trashedAt: trashReason === null ? null : EARLIER,
    trashReason,
    createdAt: 0,
    updatedAt: 0,
  };
}

/**
 * default (Default Deck), bio > cells, bio > old (in Trash).
 * n-split: one Card in cells, its Sibling in default. n-cells: only in cells. n-old: in old.
 */
function fixture(overrides: { decks?: Deck[]; notes?: Note[]; cards?: Card[] } = {}) {
  const rows = {
    decks: new Map(
      (
        overrides.decks ?? [
          deck("default", null, null, true),
          deck("bio", null),
          deck("cells", "bio"),
          deck("old", "bio", EARLIER),
        ]
      ).map((row) => [row.id, row]),
    ),
    notes: new Map(
      (overrides.notes ?? [note("n-split"), note("n-cells"), note("n-old", EARLIER)]).map((row) => [
        row.id,
        row,
      ]),
    ),
    cards: new Map(
      (
        overrides.cards ?? [
          card("c-split", "n-split", "cells"),
          card("c-sibling", "n-split", "default"),
          card("c-cells", "n-cells", "cells"),
          card("c-old", "n-old", "old", "deck"),
        ]
      ).map((row) => [row.id, row]),
    ),
  };
  return rows;
}

function plan(rows: ReturnType<typeof fixture>, change: TrashChange): TrashPlan {
  return planTrashChange(trashRowsFromMaps(rows), change, NOW);
}

function patchOf(result: TrashPlan) {
  if (!result.ok) throw new Error(result.refusal.message);
  return result.patch;
}

describe("planTrashChange", () => {
  test("moves only the subtree's active Decks; a descendant in Trash keeps its Trash time", () => {
    expect(plan(fixture(), { kind: "trash_deck", id: "bio" })).toEqual({
      ok: true,
      patch: {
        at: NOW,
        decks: [
          { id: "bio", trashedAt: NOW },
          { id: "cells", trashedAt: NOW },
        ],
        cards: [
          { id: "c-split", trashedAt: NOW, trashReason: "deck" },
          { id: "c-cells", trashedAt: NOW, trashReason: "deck" },
        ],
        // n-split keeps its Sibling in the Default Deck, so it stays active.
        notes: [{ id: "n-cells", trashedAt: NOW }],
        footprint: {
          deckIds: ["bio", "cells", "old"],
          noteIds: ["n-split", "n-cells"],
          cardIds: ["c-split", "c-cells"],
        },
      },
    });
  });

  test("refuses the Default Deck as the target and inside the subtree", () => {
    const decks = [deck("default", "bio", null, true), deck("bio", null)];
    expect(plan(fixture({ decks }), { kind: "trash_deck", id: "default" })).toEqual({
      ok: false,
      refusal: {
        code: "INVARIANT_VIOLATION",
        reason: "default_deck",
        message: "Cannot trash the Collection's Default Deck.",
      },
    });
    expect(plan(fixture({ decks }), { kind: "trash_deck", id: "bio" })).toEqual({
      ok: false,
      refusal: {
        code: "INVARIANT_VIOLATION",
        reason: "default_deck",
        message: "Cannot trash a Deck subtree containing the Default Deck.",
      },
    });
  });

  test("refuses a missing target with the online command's message", () => {
    const rows = fixture();
    for (const [change, message] of [
      [{ kind: "trash_deck", id: "gone" }, 'Deck "gone" not found.'],
      [{ kind: "restore_deck", id: "gone" }, 'Deck "gone" not found.'],
      [{ kind: "trash_card", id: "gone" }, 'Card "gone" not found.'],
      [{ kind: "restore_card", id: "gone", targetDeckId: null }, 'Card "gone" not found.'],
      [{ kind: "trash_note", id: "gone" }, 'Note "gone" not found.'],
      [{ kind: "restore_note", id: "gone", targetDeckId: null }, 'Note "gone" not found.'],
    ] as const) {
      expect(plan(rows, change)).toEqual({
        ok: false,
        refusal: { code: "ENTITY_NOT_FOUND", reason: "missing_target", message },
      });
    }
  });

  test("restores a child to the root while its parent stays in Trash", () => {
    const rows = fixture({
      decks: [
        deck("default", null, null, true),
        deck("bio", null, EARLIER),
        deck("old", "bio", EARLIER),
      ],
    });
    expect(patchOf(plan(rows, { kind: "restore_deck", id: "old" }))).toEqual({
      at: NOW,
      decks: [{ id: "old", trashedAt: null, parentDeckId: null }],
      cards: [{ id: "c-old", trashedAt: null, trashReason: null }],
      notes: [{ id: "n-old", trashedAt: null }],
      footprint: { deckIds: ["old"], noteIds: ["n-old"], cardIds: ["c-old"] },
    });
  });

  test("restores a Deck subtree's deck-trashed Cards only, leaving manual, orphan, and Note Trash", () => {
    const rows = fixture({
      decks: [deck("bio", null, EARLIER), deck("cells", "bio", EARLIER)],
      notes: [note("n", EARLIER), note("m"), note("o")],
      cards: [
        card("by-deck", "n", "cells", "deck"),
        card("manual", "m", "bio", "manual"),
        card("orphan", "o", "bio", "orphan"),
        card("by-note", "n", "bio", "note"),
      ],
    });
    expect(patchOf(plan(rows, { kind: "restore_deck", id: "bio" }))).toEqual({
      at: NOW,
      decks: [
        { id: "bio", trashedAt: null },
        { id: "cells", trashedAt: null },
      ],
      cards: [{ id: "by-deck", trashedAt: null, trashReason: null }],
      notes: [{ id: "n", trashedAt: null }],
      footprint: { deckIds: ["bio", "cells"], noteIds: ["n"], cardIds: ["by-deck"] },
    });
  });

  test("restores a Card into its Home Deck, or into an active target when that Deck is in Trash", () => {
    const rows = fixture();
    expect(patchOf(plan(rows, { kind: "restore_card", id: "c-old", targetDeckId: "bio" }))).toEqual(
      {
        at: NOW,
        decks: [],
        cards: [{ id: "c-old", trashedAt: null, trashReason: null, deckId: "bio" }],
        notes: [{ id: "n-old", trashedAt: null }],
        footprint: { deckIds: ["old", "bio"], noteIds: ["n-old"], cardIds: ["c-old"] },
      },
    );
    expect(plan(rows, { kind: "restore_card", id: "c-old", targetDeckId: null })).toMatchObject({
      ok: false,
      refusal: { code: "INVARIANT_VIOLATION", reason: "home_deck_in_trash" },
    });
    expect(plan(rows, { kind: "restore_card", id: "c-old", targetDeckId: "old" })).toEqual({
      ok: false,
      refusal: {
        code: "ENTITY_NOT_FOUND",
        reason: "target_deck_unavailable",
        message: 'Active target Home Deck "old" not found in Collection.',
      },
    });
    // A given target must be active even when the Card keeps its own Home Deck.
    const manual = fixture({ cards: [card("c", "n-split", "cells", "manual")] });
    expect(plan(manual, { kind: "restore_card", id: "c", targetDeckId: "old" })).toMatchObject({
      ok: false,
      refusal: { reason: "target_deck_unavailable" },
    });
    expect(
      plan(fixture({ cards: [card("c", "n-split", "cells", "orphan")] }), {
        kind: "restore_card",
        id: "c",
        targetDeckId: null,
      }),
    ).toMatchObject({
      ok: false,
      refusal: { code: "INVARIANT_VIOLATION", reason: "orphaned_card" },
    });
  });

  test("restores a Note's Cards without resurrecting Orphaned Cards", () => {
    const rows = fixture({
      notes: [note("n", EARLIER)],
      cards: [
        card("kept", "n", "cells", "note"),
        card("moved", "n", "old", "note"),
        card("orphan", "n", "cells", "orphan"),
      ],
    });
    expect(patchOf(plan(rows, { kind: "restore_note", id: "n", targetDeckId: "default" }))).toEqual(
      {
        at: NOW,
        decks: [],
        notes: [{ id: "n", trashedAt: null }],
        cards: [
          { id: "kept", trashedAt: null, trashReason: null, deckId: "cells" },
          { id: "moved", trashedAt: null, trashReason: null, deckId: "default" },
        ],
        footprint: {
          deckIds: ["cells", "old", "default"],
          noteIds: ["n"],
          cardIds: ["kept", "moved"],
        },
      },
    );
    expect(plan(rows, { kind: "restore_note", id: "n", targetDeckId: null })).toMatchObject({
      ok: false,
      refusal: { reason: "home_deck_in_trash" },
    });
    expect(plan(rows, { kind: "restore_note", id: "n", targetDeckId: "old" })).toMatchObject({
      ok: false,
      refusal: { reason: "target_deck_unavailable" },
    });
  });

  test("writes nothing when a Card already in Trash is moved to Trash", () => {
    expect(patchOf(plan(fixture(), { kind: "trash_card", id: "c-old" }))).toEqual({
      at: NOW,
      decks: [],
      notes: [],
      cards: [],
      footprint: { deckIds: [], noteIds: [], cardIds: [] },
    });
    expect(patchOf(plan(fixture(), { kind: "trash_card", id: "c-cells" }))).toEqual({
      at: NOW,
      decks: [],
      notes: [],
      cards: [{ id: "c-cells", trashedAt: NOW, trashReason: "manual" }],
      footprint: { deckIds: ["cells"], noteIds: ["n-cells"], cardIds: ["c-cells"] },
    });
  });

  test("moves a Note and its active Cards to Trash", () => {
    const rows = fixture({
      cards: [card("a", "n-split", "cells"), card("b", "n-split", "default", "orphan")],
    });
    expect(patchOf(plan(rows, { kind: "trash_note", id: "n-split" }))).toEqual({
      at: NOW,
      decks: [],
      notes: [{ id: "n-split", trashedAt: NOW }],
      cards: [{ id: "a", trashedAt: NOW, trashReason: "note" }],
      footprint: { deckIds: ["cells"], noteIds: ["n-split"], cardIds: ["a"] },
    });
  });

  test("writes nothing when a Note already in Trash is moved to Trash", () => {
    // ADR-0005: already in Trash keeps its own Trash time. An active Card is left alone too.
    const rows = fixture({
      notes: [note("n-old", EARLIER)],
      cards: [card("c-old", "n-old", "old", "note"), card("c-late", "n-old", "cells")],
    });
    expect(patchOf(plan(rows, { kind: "trash_note", id: "n-old" }))).toEqual({
      at: NOW,
      decks: [],
      notes: [],
      cards: [],
      footprint: { deckIds: [], noteIds: [], cardIds: [] },
    });
  });

  test("applies a patch to in-memory rows with one updatedAt", () => {
    const rows = fixture();
    applyTrashPatchToMaps(rows, patchOf(plan(rows, { kind: "trash_deck", id: "bio" })));
    expect(rows.decks.get("bio")).toMatchObject({ trashedAt: NOW, updatedAt: NOW });
    expect(rows.decks.get("old")).toMatchObject({ trashedAt: EARLIER, updatedAt: 0 });
    expect(rows.cards.get("c-split")).toMatchObject({
      trashedAt: NOW,
      trashReason: "deck",
      updatedAt: NOW,
    });
    expect(rows.notes.get("n-split")).toMatchObject({ trashedAt: null, updatedAt: 0 });
    expect(rows.notes.get("n-cells")).toMatchObject({ trashedAt: NOW, updatedAt: NOW });
  });
});

describe("trashChangeTarget", () => {
  test("reports missing, orphan, settled, and ready targets", () => {
    const rows = trashRowsFromMaps(
      fixture({
        cards: [card("orphan", "n-split", "cells", "orphan"), card("live", "n-split", "cells")],
      }),
    );
    expect(trashChangeTarget(rows, { kind: "trash_deck", id: "gone" })).toBe("missing");
    expect(
      trashChangeTarget(rows, { kind: "restore_card", id: "orphan", targetDeckId: null }),
    ).toBe("orphan");
    expect(trashChangeTarget(rows, { kind: "trash_card", id: "orphan" })).toBe("settled");
    expect(trashChangeTarget(rows, { kind: "restore_card", id: "live", targetDeckId: null })).toBe(
      "settled",
    );
    expect(trashChangeTarget(rows, { kind: "trash_deck", id: "old" })).toBe("settled");
    expect(trashChangeTarget(rows, { kind: "restore_note", id: "n-old", targetDeckId: null })).toBe(
      "ready",
    );
    expect(trashChangeTarget(rows, { kind: "trash_note", id: "n-split" })).toBe("ready");
    expect(trashChangeTarget(rows, { kind: "restore_deck", id: "old" })).toBe("ready");
  });
});
