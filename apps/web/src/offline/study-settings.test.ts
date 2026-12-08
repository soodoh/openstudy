import { expect, test } from "bun:test";
import {
  type CollectionSnapshot,
  DEFAULT_COLLECTION_UI_PREFERENCES,
  DEFAULT_DECK_PRESET_CONFIG,
  type Deck,
  type DeckPreset,
  OFFLINE_STUDY_SETTINGS_VERSION,
  type OfflineDeckChange,
  type OfflineStudySettingsChange,
} from "@openstudy/domain";
import { planOfflineDeckChange } from "./deck-hierarchy";
import { trashChangeDependencies } from "./offline-trash";
import { projectPendingReplica } from "./pending-overlay";
import {
  type OfflineStudySettingsIntent,
  planOfflineStudySettings,
  studyRulesDependencies,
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
  const planned = planOfflineStudySettings(local, ledger, intent, nextId);
  if (!planned) throw new Error("Expected a change");
  const operationId = nextId();
  const entry: OfflinePendingChange = {
    id: operationId,
    requires: planned.requires,
    releasesDependents: true,
    edit: {
      version: OFFLINE_STUDY_SETTINGS_VERSION,
      operationId,
      collectionId,
      baseRevision: 4,
      syncEpoch: "epoch",
      command: {
        type: "study_settings.offline_change",
        payload: { change: planned.change, dependsOn: [] },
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
    after: { timezone: "Asia/Tokyo", dayRolloverHour: 0 },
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
  expect(local.collection).toMatchObject({ timezone: "Asia/Tokyo", dayRolloverHour: 0 });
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

test("reuses Default protection and orders work that reads a local result", () => {
  expect(() =>
    planOfflineStudySettings(
      snapshot,
      empty,
      { kind: "deck_preset_delete", presetId: "default" },
      nextId,
    ),
  ).toThrow("Cannot delete the Collection's Default Deck Preset.");

  let ledger = empty;
  const created = queue(ledger, {
    kind: "deck_preset_create",
    name: "Local",
    config: DEFAULT_DECK_PRESET_CONFIG,
  });
  ledger = created.ledger;
  const presetId = (change(created.entry) as { presetId: string }).presetId;
  const assigned = queue(ledger, {
    kind: "deck_preset_apply_to_subdecks",
    deckId: "parent",
    presetId,
  });
  const unrelated = queue(assigned.ledger, {
    kind: "deck_settings",
    deckId: "other",
    overrides: { desiredRetention: 0.95 },
  });

  expect(assigned.entry.requires).toEqual([created.entry.id]);
  expect(change(assigned.entry)).toMatchObject({
    before: { parent: "default", child: "exam" },
  });
  expect(unrelated.entry.requires).toEqual([]);
  expect(
    planOfflineStudySettings(
      projectPendingReplica(snapshot, unrelated.ledger).snapshot,
      unrelated.ledger,
      { kind: "deck_preset_delete", presetId },
      nextId,
    )?.requires,
  ).toEqual([created.entry.id, assigned.entry.id]);
});

test("a rating depends only on settings that change its effective rules", () => {
  let ledger = empty;
  const examEdit = queue(ledger, {
    kind: "deck_preset_update",
    presetId: "exam",
    name: "exam",
    config: {
      ...DEFAULT_DECK_PRESET_CONFIG,
      easyDays: { ...DEFAULT_DECK_PRESET_CONFIG.easyDays, sun: 0 },
    },
  });
  const otherDeck = queue(examEdit.ledger, {
    kind: "deck_settings",
    deckId: "other",
    overrides: { desiredRetention: 0.95 },
  });
  const rollover = queue(otherDeck.ledger, {
    kind: "collection_preferences",
    after: { timezone: "UTC", dayRolloverHour: 2 },
  });
  ledger = rollover.ledger;

  const local = projectPendingReplica(snapshot, ledger).snapshot;
  expect(studyRulesDependencies(ledger, local.decks, "child", "parent")).toEqual([
    examEdit.entry.id,
    rollover.entry.id,
  ]);
});

test("applying a Deck Preset to subdecks uploads after a subdeck moved to Trash on this device", () => {
  const trashChild: OfflinePendingChange = {
    id: "trash-child",
    requires: [],
    releasesDependents: true,
    localTrash: { deckIds: ["child"], noteIds: [], cardIds: [] },
    edit: {
      version: 6,
      operationId: "trash-child",
      collectionId,
      baseRevision: 4,
      syncEpoch: "epoch",
      command: {
        type: "trash.offline_change",
        payload: { change: { kind: "trash_deck", id: "child" }, dependsOn: [] },
      },
    },
  };
  const ledger: OfflineSyncLedger = { ...empty, pending: [trashChild] };
  const local = {
    ...snapshot,
    decks: snapshot.decks.map((row) => (row.id === "child" ? { ...row, trashedAt: 1 } : row)),
  };

  const planned = planOfflineStudySettings(
    local,
    ledger,
    { kind: "deck_preset_apply_to_subdecks", deckId: "parent", presetId: "exam" },
    nextId,
  );

  expect(planned?.change).toMatchObject({ before: { parent: "default" } });
  expect(planned?.requires).toEqual(["trash-child"]);
});

function deckChange(id: string, deckId: string, change: OfflineDeckChange): OfflinePendingChange {
  return {
    id,
    requires: [],
    releasesDependents: true,
    edit: {
      version: 7,
      operationId: id,
      collectionId,
      baseRevision: 4,
      syncEpoch: "epoch",
      command: { type: "deck.offline_change", payload: { id: deckId, change, dependsOn: [] } },
    },
  };
}

test("settings and Deck hierarchy changes on the same Decks upload in order", () => {
  const created = deckChange("create-sub", "sub", {
    kind: "create",
    parentDeckId: "parent",
    name: "sub",
    presetId: "default",
  });
  const movedIn = deckChange("move-other", "other", {
    kind: "move",
    before: null,
    parentDeckId: "child",
  });
  const movedOut = deckChange("move-child", "child", {
    kind: "move",
    before: "parent",
    parentDeckId: null,
  });
  const renamed = deckChange("rename-child", "child", {
    kind: "rename",
    before: "child",
    name: "Child",
  });
  const elsewhere = deckChange("create-root", "root", {
    kind: "create",
    parentDeckId: null,
    name: "root",
    presetId: "default",
  });

  // The displayed subtree includes Decks created, moved, or renamed on this device.
  let ledger: OfflineSyncLedger = { ...empty, pending: [created, movedIn, renamed, elsewhere] };
  let local = projectPendingReplica(snapshot, ledger).snapshot;
  const apply = { kind: "deck_preset_apply_to_subdecks", deckId: "parent", presetId: "exam" };
  expect(
    planOfflineStudySettings(local, ledger, apply as OfflineStudySettingsIntent, nextId)?.requires,
  ).toEqual(["create-sub", "move-other", "rename-child"]);

  // A subdeck moved out of the subtree on this device is still in it on the Instance.
  ledger = { ...empty, pending: [movedOut] };
  local = projectPendingReplica(snapshot, ledger).snapshot;
  expect(
    planOfflineStudySettings(local, ledger, apply as OfflineStudySettingsIntent, nextId)?.requires,
  ).toEqual(["move-child"]);

  // Settings for a Deck created on this device wait for its creation.
  ledger = { ...empty, pending: [created, elsewhere] };
  local = projectPendingReplica(snapshot, ledger).snapshot;
  expect(
    planOfflineStudySettings(
      local,
      ledger,
      { kind: "deck_settings", deckId: "sub", overrides: { desiredRetention: 0.95 } },
      nextId,
    )?.requires,
  ).toEqual(["create-sub"]);

  // A new Deck waits for the local Deck Preset it inherits from its parent.
  const presetCreated = queue(empty, {
    kind: "deck_preset_create",
    name: "Local",
    config: DEFAULT_DECK_PRESET_CONFIG,
  });
  const presetId = (change(presetCreated.entry) as { presetId: string }).presetId;
  const assigned = queue(presetCreated.ledger, {
    kind: "deck_settings",
    deckId: "parent",
    presetId,
  });
  const unrelated = queue(assigned.ledger, {
    kind: "deck_settings",
    deckId: "other",
    overrides: { desiredRetention: 0.95 },
  });
  ledger = unrelated.ledger;
  local = projectPendingReplica(snapshot, ledger).snapshot;
  expect(
    planOfflineDeckChange(local, ledger.pending, {
      kind: "create",
      name: "Nested",
      parentDeckId: "parent",
    }),
  ).toMatchObject({ status: "planned", requires: [presetCreated.entry.id, assigned.entry.id] });
  expect(
    planOfflineDeckChange(local, ledger.pending, { kind: "rename", deckId: "parent", name: "P" }),
  ).toMatchObject({ status: "planned", requires: [] });

  // The Instance checks settings written to a Deck before moving it to Trash.
  expect(
    trashChangeDependencies(ledger.pending, { deckIds: ["other"], noteIds: [], cardIds: [] }),
  ).toEqual([unrelated.entry.id]);
});

function deckTrash(id: string, kind: "trash_deck" | "restore_deck", deckId: string) {
  return {
    id,
    requires: [],
    releasesDependents: true,
    localTrash: { deckIds: [deckId], noteIds: [], cardIds: [] },
    edit: {
      version: 6,
      operationId: id,
      collectionId,
      baseRevision: 4,
      syncEpoch: "epoch",
      command: {
        type: "trash.offline_change",
        payload: { change: { kind, id: deckId }, dependsOn: [] },
      },
    },
  } satisfies OfflinePendingChange;
}

test("per-Deck settings upload after that Deck's Trash or restore on this device", () => {
  const restored = deckTrash("restore-other", "restore_deck", "other");
  const ledger: OfflineSyncLedger = { ...empty, pending: [restored] };
  expect(
    planOfflineStudySettings(
      snapshot,
      ledger,
      { kind: "deck_settings", deckId: "other", overrides: { desiredRetention: 0.95 } },
      nextId,
    )?.requires,
  ).toEqual(["restore-other"]);
  expect(
    planOfflineStudySettings(
      snapshot,
      ledger,
      { kind: "deck_settings", deckId: "parent", overrides: { desiredRetention: 0.95 } },
      nextId,
    )?.requires,
  ).toEqual([]);
});

test("deleting a Deck Preset waits for a held Deck creation or assignment that uses it", () => {
  const held = { kind: "held", message: "Waiting" } as const;
  const createdWithExam = {
    ...deckChange("create-held", "held-deck", {
      kind: "create",
      parentDeckId: null,
      name: "Held",
      presetId: "exam",
    }),
    problem: held,
  };
  const assignedExam: OfflinePendingChange = {
    ...queue(empty, { kind: "deck_settings", deckId: "parent", presetId: "exam" }).entry,
    problem: held,
  };
  const unrelated = {
    ...deckChange("create-other", "other-deck", {
      kind: "create",
      parentDeckId: null,
      name: "Other",
      presetId: "default",
    }),
    problem: held,
  };
  // Held work is not in the local view, but the Instance may still apply it later.
  expect(
    planOfflineStudySettings(
      snapshot,
      empty,
      { kind: "deck_preset_delete", presetId: "exam" },
      nextId,
      [createdWithExam, assignedExam, unrelated],
    )?.requires,
  ).toEqual(["create-held", assignedExam.id]);
});
