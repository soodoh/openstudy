import { expect, test } from "bun:test";
import {
  type CollectionPull,
  type CollectionSnapshot,
  DEFAULT_COLLECTION_UI_PREFERENCES,
  DEFAULT_DECK_PRESET_CONFIG,
  type Deck,
  type MediaAsset,
} from "@openstudy/domain";
import { applyCollectionPull, keptMediaCopies, pullRefreshesBaselines } from "./replica-pull";

type PullChanges = Extract<CollectionPull, { kind: "changes" }>;

const collectionId = "collection";
const cursor = { collectionId, revision: 4, syncEpoch: "epoch" };

function deck(id: string, name: string, parentDeckId: string | null = null): Deck {
  return {
    id,
    collectionId,
    parentDeckId,
    name,
    presetId: "preset-default",
    isDefault: false,
    overrides: {},
    trashedAt: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

function asset(id: string): MediaAsset {
  return {
    id,
    collectionId,
    originalFilename: `${id}.png`,
    mimeType: "image/png",
    byteSize: 10,
    sha256: "0".repeat(64),
    isStaticTemplateAsset: false,
    createdAt: 1,
  };
}

const collection: CollectionSnapshot["collection"] = {
  id: collectionId,
  userId: "learner",
  timezone: "UTC",
  timezoneAutomatic: true,
  dayRolloverHour: 4,
  trashRetentionDays: 30,
  unusedMediaCleanupEnabled: true,
  unusedMediaCleanupHour: 3,
  unusedMediaGraceHours: 24,
  uiPreferences: DEFAULT_COLLECTION_UI_PREFERENCES,
  revision: 4,
  createdAt: 1,
  updatedAt: 1,
};

const snapshot: CollectionSnapshot = {
  version: 1,
  instanceOrigin: "https://openstudy.test",
  cursor,
  collection,
  decks: [deck("deck-a", "A"), deck("deck-b", "B", "deck-a")],
  deckPresets: [
    {
      id: "preset-default",
      collectionId,
      name: "Default",
      isDefault: true,
      config: DEFAULT_DECK_PRESET_CONFIG,
      createdAt: 1,
      updatedAt: 1,
    },
    {
      id: "preset-gone",
      collectionId,
      name: "Gone",
      isDefault: false,
      config: DEFAULT_DECK_PRESET_CONFIG,
      createdAt: 1,
      updatedAt: 1,
    },
  ],
  filteredDecks: [],
  noteTypes: [],
  notes: [],
  cards: [],
  tags: [],
  mediaAssets: [asset("asset-old")],
  studyUsage: { studyDay: "2050-01-01", byCardId: {} },
};

const noRows = { upserts: [], deletedIds: [] };

const pull: PullChanges = {
  kind: "changes",
  from: cursor,
  cursor: { ...cursor, revision: 7 },
  updatedAt: 70,
  studyUsage: { studyDay: "2050-01-01", byCardId: {} },
  collection: { ...collection, timezone: "Europe/Paris", revision: 7, updatedAt: 70 },
  notes: noRows,
  cards: noRows,
  tags: noRows,
  decks: { upserts: [deck("deck-a", "Renamed"), deck("deck-c", "C")], deletedIds: ["deck-b"] },
  deckPresets: { upserts: [], deletedIds: ["preset-gone"] },
  mediaAssets: { upserts: [asset("asset-new")], deletedIds: [] },
};

test("a pull replaces Deck, Deck Preset, Media Asset, and Collection rows in the replica", () => {
  const next = applyCollectionPull(snapshot, pull);
  expect(next.cursor).toEqual({ ...cursor, revision: 7 });
  expect(next.decks.map(({ id, name }) => [id, name])).toEqual([
    ["deck-a", "Renamed"],
    ["deck-c", "C"],
  ]);
  expect(next.deckPresets.map(({ id }) => id)).toEqual(["preset-default"]);
  expect(next.mediaAssets.map(({ id }) => id)).toEqual(["asset-old", "asset-new"]);
  expect(next.collection).toMatchObject({ timezone: "Europe/Paris", revision: 7, updatedAt: 70 });
});

test("a pull from an Instance without the newer row kinds only advances the Collection checkpoint", () => {
  const {
    collection: _collection,
    decks: _decks,
    deckPresets: _deckPresets,
    mediaAssets: _mediaAssets,
    ...older
  } = pull;
  const next = applyCollectionPull(snapshot, older as PullChanges);
  expect(next.decks).toBe(snapshot.decks);
  expect(next.deckPresets).toBe(snapshot.deckPresets);
  expect(next.mediaAssets).toBe(snapshot.mediaAssets);
  expect(next.collection).toEqual({ ...collection, revision: 7, updatedAt: 70 });
});

test("downloaded copies survive only while their Media Asset identity is unchanged", () => {
  const replaced = { ...asset("asset-replaced"), sha256: "1".repeat(64), byteSize: 11 };
  const previous = [asset("asset-same"), asset("asset-replaced"), asset("asset-deleted")];
  const next = [asset("asset-same"), replaced, asset("asset-new")];
  const copies = ["asset-same", "asset-replaced", "asset-deleted"];
  expect([...keptMediaCopies(previous, next, copies)]).toEqual(["asset-same"]);
});

const todayStats = (currentStudyDay: string, learn: number) => ({
  currentStudyDay,
  collection: {
    countsByKind: { learn, review: 0, relearn: 0, cram: 0 },
    durationMs: learn * 1_000,
    againCount: 0,
    scheduledCount: learn,
    scheduledPassCount: learn,
    newCardsCount: learn,
  },
  byHomeDeck: {},
  newCardReviewCounts: {},
  streakBeforeToday: 0,
  studiedYesterday: false,
});

test("a pull replaces the Today Stats baseline with the one at its checkpoint", () => {
  const counted = { ...snapshot, todayStats: todayStats("2050-01-01", 1) };
  const refreshed = { ...pull, todayStats: todayStats("2050-01-01", 2) };
  expect(applyCollectionPull(counted, refreshed).todayStats).toEqual(todayStats("2050-01-01", 2));
  // A baseline from an older checkpoint could count a now-verified Review twice.
  expect(applyCollectionPull(counted, pull).todayStats).toBeUndefined();
});

test("an unchanged checkpoint still publishes a new Study Day or a first Today Stats baseline", () => {
  const same = { ...pull, cursor };
  const counted = { ...snapshot, todayStats: todayStats("2050-01-01", 1) };
  const sameDay = { ...same, todayStats: todayStats("2050-01-01", 1) };
  expect(pullRefreshesBaselines(counted, sameDay)).toBe(false);
  expect(pullRefreshesBaselines(snapshot, sameDay)).toBe(true);
  const nextDay = { ...same, todayStats: todayStats("2050-01-02", 0) };
  expect(pullRefreshesBaselines(counted, nextDay)).toBe(true);
  const nextUsage = { ...sameDay, studyUsage: { studyDay: "2050-01-02", byCardId: {} } };
  expect(pullRefreshesBaselines(counted, nextUsage)).toBe(true);
});
