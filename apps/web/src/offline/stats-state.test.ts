import { expect, test } from "bun:test";
import {
  type Card,
  COLLECTION_SNAPSHOT_VERSION,
  type CollectionSnapshot,
  createInitialSchedulingState,
  DEFAULT_DECK_PRESET_CONFIG,
  type Deck,
  type Note,
  type SchedulingState,
} from "@openstudy/domain";
import { readOfflineCardStats } from "./stats-state";

const collectionId = "collection";
const base = { collectionId, createdAt: 0, updatedAt: 0 };
// 03:59 in New York is still the previous Study Day with a 04:00 rollover.
const beforeRollover = Date.parse("2026-07-11T07:59:00Z");

function deck(id: string, parentDeckId: string | null, trashedAt: number | null = null): Deck {
  const fields = { id, parentDeckId, name: id, isDefault: false, presetId: "preset" };
  return { ...base, ...fields, overrides: {}, trashedAt };
}

function cardWithNote(
  id: string,
  deckId: string,
  scheduling: Partial<SchedulingState> = {},
  noteTrashedAt: number | null = null,
): { card: Card; note: Note } {
  return {
    card: {
      ...base,
      id,
      deckId,
      noteId: `${id}-note`,
      generationKey: "template",
      scheduling: { ...createInitialSchedulingState(), ...scheduling },
      trashedAt: null,
      trashReason: null,
    },
    note: {
      ...base,
      id: `${id}-note`,
      noteTypeId: "basic",
      fields: { Front: id },
      tags: [],
      sortFieldNormalized: id,
      trashedAt: noteTrashedAt,
    },
  };
}

function snapshot(pairs: readonly { card: Card; note: Note }[]): CollectionSnapshot {
  return {
    version: COLLECTION_SNAPSHOT_VERSION,
    instanceOrigin: "https://openstudy.test",
    cursor: { collectionId, revision: 1 },
    collection: {
      id: collectionId,
      userId: "learner",
      timezone: "America/New_York",
      dayRolloverHour: 4,
      createdAt: 0,
      updatedAt: 0,
    } as CollectionSnapshot["collection"],
    decks: [deck("science", null), deck("biology", "science"), deck("trashed", "science", 1)],
    deckPresets: [
      {
        ...base,
        id: "preset",
        name: "Default",
        isDefault: true,
        config: DEFAULT_DECK_PRESET_CONFIG,
      },
    ] as CollectionSnapshot["deckPresets"],
    filteredDecks: [],
    noteTypes: [],
    notes: pairs.map(({ note }) => note),
    cards: pairs.map(({ card }) => card),
    tags: [],
    mediaAssets: [],
  };
}

test("offline Stats count local overlay Cards in the Deck subtree on the device's Study Day", () => {
  const replica = snapshot([
    cardWithNote("new", "science"),
    cardWithNote("buried-today", "biology", { state: "review", buriedUntilDay: "2026-07-10" }),
    // An offline Note trash leaves its Cards untouched in the overlay; they are no longer active.
    cardWithNote("trashed-note", "biology", {}, 0),
    cardWithNote("outside", "elsewhere"),
  ]);
  const science = { kind: "deck", deckId: "science" } as const;

  const before = readOfflineCardStats(replica, science, beforeRollover, false);
  expect(before.currentStudyDay).toBe("2026-07-10");
  expect(before.stats).toMatchObject({
    status: "ready",
    cardCounts: {
      totalCards: 2,
      totalNotes: 2,
      countsByBucket: { suspended: 0, buried: 1, new: 1, learning: 0, young: 0, mature: 0 },
    },
  });
  // Burial ends at rollover without any local write.
  const after = readOfflineCardStats(replica, science, beforeRollover + 60_000, false);
  expect(after.currentStudyDay).toBe("2026-07-11");
  expect(after.stats).toMatchObject({
    cardCounts: { countsByBucket: { buried: 0, young: 1 } },
  });
  expect(
    readOfflineCardStats(replica, { kind: "deck", deckId: "trashed" }, beforeRollover, false),
  ).toMatchObject({ stats: { status: "deck_not_found" } });
});
