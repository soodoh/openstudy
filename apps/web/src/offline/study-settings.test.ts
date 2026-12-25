import { expect, test } from "bun:test";
import {
  type CollectionSnapshot,
  DEFAULT_COLLECTION_UI_PREFERENCES,
  DEFAULT_DECK_PRESET_CONFIG,
  type Deck,
  type DeckPreset,
  OFFLINE_STUDY_SETTINGS_VERSION,
  type OfflineStudySettingsChange,
} from "@openstudy/domain";
import { hasPendingCollectionPreferences } from "./pending-kinds/settings";
import { projectPendingReplica } from "./pending-overlay";
import {
  describeStudySettingsChange,
  instanceStudySettings,
  type OfflineStudySettingsIntent,
  planOfflineStudySettings,
  rebaseStudySettingsChange,
} from "./study-settings";
import type { OfflinePendingChange, OfflineSyncLedger } from "./sync-ledger";

const collectionId = "collection";

function deck(id: string, presetId = "default", parentDeckId: string | null = null): Deck {
  return {
    id,
    collectionId,
    parentDeckId,
    name: id,
    presetId,
    isDefault: false,
    overrides: {},
    trashedAt: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

function preset(id: string, isDefault = false): DeckPreset {
  return {
    id,
    collectionId,
    name: id,
    isDefault,
    config: DEFAULT_DECK_PRESET_CONFIG,
    createdAt: 1,
    updatedAt: 1,
  };
}

const snapshot: CollectionSnapshot = {
  version: 1,
  instanceOrigin: "https://openstudy.test",
  cursor: { collectionId, revision: 4, syncEpoch: "epoch" },
  collection: {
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
  },
  decks: [deck("parent"), deck("child", "exam", "parent"), deck("other", "exam")],
  deckPresets: [preset("default", true), preset("exam")],
  filteredDecks: [],
  noteTypes: [],
  notes: [],
  cards: [],
  tags: [],
  mediaAssets: [],
};

let ids = 0;
const nextId = () => `op-${++ids}`;

function queue(
  ledger: OfflineSyncLedger,
  intent: OfflineStudySettingsIntent,
): { ledger: OfflineSyncLedger; entry: OfflinePendingChange } {
  const local = projectPendingReplica(snapshot, ledger).snapshot;
  const planned = planOfflineStudySettings(local, intent, nextId);
  if (!planned) throw new Error("Expected a change");
  const operationId = nextId();
  const entry: OfflinePendingChange = {
    id: operationId,
    requires: [],
    releasesDependents: true,
    edit: {
      version: OFFLINE_STUDY_SETTINGS_VERSION,
      operationId,
      collectionId,
      baseRevision: 4,
      syncEpoch: "epoch",
      command: {
        type: "study_settings.offline_change",
        payload: { change: planned, dependsOn: [] },
      },
    },
  };
  return { ledger: { ...ledger, pending: [...ledger.pending, entry] }, entry };
}

const empty: OfflineSyncLedger = { pending: [], verified: [] };

function change(entry: OfflinePendingChange): OfflineStudySettingsChange {
  if (entry.edit.version !== OFFLINE_STUDY_SETTINGS_VERSION) throw new Error("Not a setting");
  return entry.edit.command.payload.change;
}

test("queued settings survive as a local overlay with the online reassignment rules", () => {
  let ledger = empty;
  ({ ledger } = queue(ledger, {
    kind: "deck_settings",
    deckId: "parent",
    overrides: { todayDailyLimits: { newPerDay: 3, studyDay: "2050-01-02" } },
  }));
  ({ ledger } = queue(ledger, { kind: "deck_preset_delete", presetId: "exam" }));
  ({ ledger } = queue(ledger, {
    kind: "collection_preferences",
    after: { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 0 },
  }));

  const local = projectPendingReplica(snapshot, ledger).snapshot;

  expect(local.deckPresets.map(({ id }) => id)).toEqual(["default"]);
  expect(local.decks.map(({ id, presetId }) => [id, presetId])).toEqual([
    ["parent", "default"],
    ["child", "default"],
    ["other", "default"],
  ]);
  expect(local.decks[0]?.overrides).toEqual({
    todayDailyLimits: { newPerDay: 3, studyDay: "2050-01-02" },
  });
  expect(local.collection).toMatchObject({
    timezone: "Asia/Tokyo",
    timezoneAutomatic: false,
    dayRolloverHour: 0,
  });
  expect(change(ledger.pending[1] as OfflinePendingChange)).toMatchObject({
    reassignedDeckIds: ["child", "other"],
  });
});

test("an Instance-rejected settings change is not shown as local study rules", () => {
  const { entry } = queue(empty, {
    kind: "deck_preset_update",
    presetId: "exam",
    name: "Exam",
    config: { ...DEFAULT_DECK_PRESET_CONFIG, newPerDay: 99 },
  });
  const ledger: OfflineSyncLedger = {
    ...empty,
    pending: [{ ...entry, problem: { kind: "conflict", message: "Changed", revision: 5 } }],
  };

  const local = projectPendingReplica(snapshot, ledger).snapshot;

  expect(local.deckPresets.find(({ id }) => id === "exam")).toMatchObject({
    name: "exam",
    config: { newPerDay: DEFAULT_DECK_PRESET_CONFIG.newPerDay },
  });
});

test("reuses Default protection and reads the subtree's Deck Presets from the local view", () => {
  expect(() =>
    planOfflineStudySettings(snapshot, { kind: "deck_preset_delete", presetId: "default" }, nextId),
  ).toThrow("Cannot delete the Collection's Default Deck Preset.");

  const created = queue(empty, {
    kind: "deck_preset_create",
    name: "Local",
    config: DEFAULT_DECK_PRESET_CONFIG,
  });
  const presetId = (change(created.entry) as { presetId: string }).presetId;
  const assigned = queue(created.ledger, {
    kind: "deck_preset_apply_to_subdecks",
    deckId: "parent",
    presetId,
  });
  expect(change(assigned.entry)).toMatchObject({
    before: { parent: "default", child: "exam" },
  });
});

test("plans and projects an automatic time zone change in the local overlay", () => {
  const { ledger, entry } = queue(empty, {
    kind: "collection_preferences",
    after: { timezone: "Asia/Tokyo", timezoneAutomatic: true, dayRolloverHour: 4 },
    automatic: true,
  });
  expect(change(entry)).toEqual({
    kind: "collection_preferences",
    before: { timezone: "UTC", timezoneAutomatic: true, dayRolloverHour: 4 },
    after: { timezone: "Asia/Tokyo", timezoneAutomatic: true, dayRolloverHour: 4 },
    automatic: true,
  });
  const local = projectPendingReplica(snapshot, ledger).snapshot;
  expect(local.collection).toMatchObject({ timezone: "Asia/Tokyo", timezoneAutomatic: true });
});

test("Automatic -> Fixed on the displayed zone pins timezone in overlay, Sync Hub descriptions, and rebase", () => {
  const laSnapshot: CollectionSnapshot = {
    ...snapshot,
    collection: {
      ...snapshot.collection,
      timezone: "America/Los_Angeles",
      timezoneAutomatic: true,
    },
  };
  const pinChange = planOfflineStudySettings(
    laSnapshot,
    {
      kind: "collection_preferences",
      after: { timezone: "America/Los_Angeles", timezoneAutomatic: false, dayRolloverHour: 4 },
    },
    nextId,
  );
  expect(pinChange).not.toBeNull();
  if (!pinChange) return;

  // Even if a pull advances canonical to Tokyo, local overlay stays pinned to Fixed Los Angeles.
  const pulledTokyo: CollectionSnapshot = {
    ...laSnapshot,
    collection: { ...laSnapshot.collection, timezone: "Asia/Tokyo", timezoneAutomatic: true },
  };
  const entry: OfflinePendingChange = {
    id: "pin-la",
    requires: [],
    releasesDependents: true,
    authoredAt: 100,
    edit: {
      version: OFFLINE_STUDY_SETTINGS_VERSION,
      operationId: "pin-la",
      collectionId,
      baseRevision: 1,
      syncEpoch: "epoch",
      command: {
        type: "study_settings.offline_change",
        payload: { change: pinChange, dependsOn: [] },
      },
    },
  };
  const overlay = projectPendingReplica(pulledTokyo, { pending: [entry], verified: [] }).snapshot;
  expect(overlay.collection).toMatchObject({
    timezone: "America/Los_Angeles",
    timezoneAutomatic: false,
  });

  // Sync Hub displays both timezone and timezoneAutomatic and can rebase "Apply mine" over Paris.
  const fixedParis: CollectionSnapshot = {
    ...laSnapshot,
    collection: { ...laSnapshot.collection, timezone: "Europe/Paris", timezoneAutomatic: false },
  };
  expect(describeStudySettingsChange(pinChange)).toEqual([
    { label: "timezone", value: "America/Los_Angeles" },
    { label: "timezoneAutomatic", value: false },
  ]);
  expect(instanceStudySettings(fixedParis, pinChange)).toEqual([
    { label: "timezone", value: "Europe/Paris" },
    { label: "timezoneAutomatic", value: false },
  ]);
  expect(rebaseStudySettingsChange(fixedParis, pinChange)).toEqual({
    kind: "collection_preferences",
    before: { timezone: "Europe/Paris", timezoneAutomatic: false, dayRolloverHour: 4 },
    after: { timezone: "America/Los_Angeles", timezoneAutomatic: false, dayRolloverHour: 4 },
  });
});

test("Fixed -> Fixed timezone edit preserves Fixed mode in overlay, Sync Hub descriptions, and rebase", () => {
  const fixedTokyo: CollectionSnapshot = {
    ...snapshot,
    collection: {
      ...snapshot.collection,
      timezone: "Asia/Tokyo",
      timezoneAutomatic: false,
    },
  };
  const fixedLaChange = planOfflineStudySettings(
    fixedTokyo,
    {
      kind: "collection_preferences",
      after: { timezone: "America/Los_Angeles", timezoneAutomatic: false, dayRolloverHour: 4 },
    },
    nextId,
  );
  expect(fixedLaChange).not.toBeNull();
  if (!fixedLaChange) return;

  // Even after pulling Automatic Tokyo, local overlay stays on Fixed Los Angeles.
  const pulledAutoTokyo: CollectionSnapshot = {
    ...fixedTokyo,
    collection: { ...fixedTokyo.collection, timezone: "Asia/Tokyo", timezoneAutomatic: true },
  };
  const entry: OfflinePendingChange = {
    id: "fixed-la",
    requires: [],
    releasesDependents: true,
    authoredAt: 100,
    edit: {
      version: OFFLINE_STUDY_SETTINGS_VERSION,
      operationId: "fixed-la",
      collectionId,
      baseRevision: 1,
      syncEpoch: "epoch",
      command: {
        type: "study_settings.offline_change",
        payload: { change: fixedLaChange, dependsOn: [] },
      },
    },
  };
  const overlay = projectPendingReplica(pulledAutoTokyo, {
    pending: [entry],
    verified: [],
  }).snapshot;
  expect(overlay.collection).toMatchObject({
    timezone: "America/Los_Angeles",
    timezoneAutomatic: false,
  });

  // Sync Hub displays both timezone and timezoneAutomatic and rebases into Fixed Los Angeles.
  const autoParis: CollectionSnapshot = {
    ...fixedTokyo,
    collection: { ...fixedTokyo.collection, timezone: "Europe/Paris", timezoneAutomatic: true },
  };
  expect(describeStudySettingsChange(fixedLaChange)).toEqual([
    { label: "timezone", value: "America/Los_Angeles" },
    { label: "timezoneAutomatic", value: false },
  ]);
  expect(instanceStudySettings(autoParis, fixedLaChange)).toEqual([
    { label: "timezone", value: "Europe/Paris" },
    { label: "timezoneAutomatic", value: true },
  ]);
  expect(rebaseStudySettingsChange(autoParis, fixedLaChange)).toEqual({
    kind: "collection_preferences",
    before: { timezone: "Europe/Paris", timezoneAutomatic: true, dayRolloverHour: 4 },
    after: { timezone: "America/Los_Angeles", timezoneAutomatic: false, dayRolloverHour: 4 },
  });
  expect(rebaseStudySettingsChange(pulledAutoTokyo, fixedLaChange)).toEqual({
    kind: "collection_preferences",
    before: { timezone: "Asia/Tokyo", timezoneAutomatic: true, dayRolloverHour: 4 },
    after: { timezone: "America/Los_Angeles", timezoneAutomatic: false, dayRolloverHour: 4 },
  });

  // A rollover-only edit in Fixed mode does NOT assert timezoneAutomatic or overwrite Automatic.
  const rolloverOnly = planOfflineStudySettings(
    fixedTokyo,
    {
      kind: "collection_preferences",
      after: { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 5 },
    },
    nextId,
  );
  expect(rolloverOnly).not.toBeNull();
  if (!rolloverOnly) return;
  expect(describeStudySettingsChange(rolloverOnly)).toEqual([
    { label: "dayRolloverHour", value: 5 },
  ]);
  const rolloverEntry: OfflinePendingChange = {
    id: "rollover-only",
    requires: [],
    releasesDependents: true,
    authoredAt: 100,
    edit: {
      version: OFFLINE_STUDY_SETTINGS_VERSION,
      operationId: "rollover-only",
      collectionId,
      baseRevision: 1,
      syncEpoch: "epoch",
      command: {
        type: "study_settings.offline_change",
        payload: { change: rolloverOnly, dependsOn: [] },
      },
    },
  };
  expect(
    projectPendingReplica(pulledAutoTokyo, { pending: [rolloverEntry], verified: [] }).snapshot
      .collection,
  ).toMatchObject({ timezone: "Asia/Tokyo", timezoneAutomatic: true, dayRolloverHour: 5 });
});

test("hasPendingCollectionPreferences ignores Unsupported Pending Changes safely without throwing", () => {
  const unsupported = {
    id: "future-v8",
    requires: [],
    releasesDependents: true,
    authoredAt: 100,
    edit: {
      version: OFFLINE_STUDY_SETTINGS_VERSION,
      operationId: "future-v8",
      collectionId,
      baseRevision: 1,
      syncEpoch: "epoch",
      command: { type: "study_settings.future_change", payload: {} },
    },
  } as unknown as OfflinePendingChange;
  expect(hasPendingCollectionPreferences([unsupported])).toBe(false);
});
