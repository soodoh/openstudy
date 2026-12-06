import { expect, test } from "bun:test";
import {
  type Card,
  createInitialSchedulingState,
  type Deck,
  type Note,
  type NoteType,
  type SchedulingState,
  serializeImageOcclusionPayload,
} from "@openstudy/domain";
import { getStudyDay } from "@openstudy/scheduler";
import { buildDeckMediaWindow } from "./deck-media-window";

const collectionId = "collection";
const dates = { timezone: "America/New_York", dayRolloverHour: 4 };
const base = { collectionId, createdAt: 0, updatedAt: 0 };

function deck(id: string, parentDeckId: string | null = null): Deck {
  return {
    ...base,
    id,
    parentDeckId,
    name: id,
    isDefault: false,
    presetId: "preset",
    overrides: {},
    trashedAt: null,
  };
}

function noteType(kind: NoteType["kind"], fieldKind: NoteType["fields"][number]["kind"]): NoteType {
  return {
    ...base,
    id: kind,
    kind,
    name: kind,
    builtInKind: null,
    fields: [
      { id: "field", name: "Front", kind: fieldKind, ordinal: 0, sticky: false, rtl: false },
      { id: "unused", name: "Unused", kind: "rich_text", ordinal: 1, sticky: false, rtl: false },
    ],
    css: "@font-face { font-family: example; src: url(openstudy-media://font); }",
    cardTemplates: [
      {
        id: "template",
        name: "Card 1",
        noteTypeId: kind,
        ordinal: 0,
        frontTemplate: '<img src="openstudy-media://template-image">{{Front}}',
        backTemplate: "{{FrontSide}}",
        deckOverrideId: null,
      },
    ],
  };
}

function cardWithNote(
  id: string,
  scheduling: Partial<SchedulingState>,
  kind: NoteType["kind"] = "standard",
): { card: Card; note: Note } {
  return {
    card: {
      ...base,
      id,
      deckId: "child",
      noteId: id,
      generationKey: kind === "image_occlusion" ? "group" : "template",
      scheduling: { ...createInitialSchedulingState(), ...scheduling },
      trashedAt: null,
      trashReason: null,
    },
    note: {
      ...base,
      id,
      noteTypeId: kind,
      fields: {
        Front:
          kind === "image_occlusion"
            ? serializeImageOcclusionPayload({
                imageAssetId: id,
                naturalWidth: 100,
                naturalHeight: 100,
                revealMode: "hide-one-guess-one",
                shapes: [
                  {
                    id: "mask",
                    groupId: "group",
                    kind: "rect",
                    x: 0,
                    y: 0,
                    width: 0.5,
                    height: 0.5,
                  },
                ],
              })
            : `<img src="openstudy-media://${id}"><img src="https://example.test/not-canonical">`,
        Unused: '<img src="openstudy-media://not-rendered">',
      },
      tags: [],
      sortFieldNormalized: "",
      trashedAt: null,
    },
  };
}

test("Deck media covers today and six more Study Days across a DST rollover", () => {
  const pairs = [
    cardWithNote("new", {}),
    cardWithNote("overdue", { state: "review", dueDay: "2026-03-05" }),
    cardWithNote(
      "seventh-day-occlusion",
      { state: "review", dueDay: "2026-03-13" },
      "image_occlusion",
    ),
    cardWithNote("seventh-day-learning", {
      state: "learning",
      dueAt: Date.parse("2026-03-14T07:59:59Z"),
    }),
    cardWithNote("eighth-day-review", { state: "review", dueDay: "2026-03-14" }),
    cardWithNote("eighth-day-learning", {
      state: "relearning",
      dueAt: Date.parse("2026-03-14T08:00:00Z"),
    }),
    cardWithNote("buried-within-window", { buriedUntilDay: "2026-03-12" }),
    cardWithNote("buried-through-seventh", { buriedUntilDay: "2026-03-13" }),
    cardWithNote("buried-past-window", { buriedUntilDay: "2026-03-20" }),
    cardWithNote("suspended", { suspended: true }),
    cardWithNote("filtered", { filteredDeckId: "custom-study" }),
  ];
  const snapshot = {
    collection: dates,
    decks: [deck("parent"), deck("child", "parent"), deck("unrelated")],
    notes: pairs.map(({ note }) => note),
    cards: pairs.map(({ card }) => card),
    noteTypes: [noteType("standard", "rich_text"), noteType("image_occlusion", "image_occlusion")],
  };
  const before = buildDeckMediaWindow(
    snapshot,
    getStudyDay(Date.parse("2026-03-08T07:59:59Z"), dates),
  );
  const parentBefore = before.get("parent");
  expect([...(parentBefore?.assetIds ?? [])].sort()).toEqual([
    "buried-within-window",
    "font",
    "new",
    "overdue",
    "seventh-day-learning",
    "seventh-day-occlusion",
    "template-image",
  ]);
  expect(before.get("child")?.assetIds).toEqual(before.get("parent")?.assetIds);
  expect(before.get("unrelated")?.assetIds.size).toBe(0);
  const after = buildDeckMediaWindow(
    snapshot,
    getStudyDay(Date.parse("2026-03-08T08:00:00Z"), dates),
  );
  expect(
    [...(after.get("parent")?.assetIds ?? [])]
      .filter((id) => !parentBefore?.assetIds.has(id))
      .sort(),
  ).toEqual(["buried-through-seventh", "eighth-day-learning", "eighth-day-review"]);
});
