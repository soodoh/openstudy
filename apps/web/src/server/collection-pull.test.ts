import { afterEach, expect, test } from "bun:test";
import {
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  migrateDatabase,
  openDatabase,
  storeMediaAsset,
  user,
} from "@openstudy/db";
import {
  COLLECTION_PULL_VERSION,
  type CollectionCursor,
  DEFAULT_DECK_PRESET_CONFIG,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  type DomainCommand,
  LEGACY_COLLECTION_PULL_VERSION,
  OFFLINE_MEDIA_UPLOAD_VERSION,
  type PendingChangeCheckpoint,
  type PendingDeckChange,
  type PendingMediaUpload,
  type PendingNoteChange,
  type SchedulingState,
} from "@openstudy/domain";
import { createCollectionNote } from "./collection-service";
import { getUserCollectionSnapshot, reseedUserCollection } from "./collection-snapshot-service";
import { applyUserOfflineChange, getUserCollectionChanges } from "./collection-sync-service";
import { collectionOf, createTempDirTracker } from "./test-helpers";

const origin = "https://openstudy.test";
const dirs = createTempDirTracker("openstudy-pull-");
const connections: ReturnType<typeof openDatabase>[] = [];

afterEach(() => {
  for (const connection of connections.splice(0)) connection.close();
  dirs.cleanup();
});

function data<T>(result: { ok: true; data: T } | { ok: false; error: string }): T {
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

async function setup() {
  const db = openDatabase({ dataDir: dirs.create() });
  connections.push(db);
  migrateDatabase(db);
  db.db
    .insert(user)
    .values({
      id: "learner",
      name: "Learner",
      email: "learner@example.test",
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .run();
  const { defaultDeckId, defaultPresetId } = ensureUserCollectionSeeded(db, "learner", {
    timezone: "UTC",
    dayRolloverHour: 4,
  });
  const initial = data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin));
  const basic = initial.noteTypes.find(({ builtInKind }) => builtInKind === "basic");
  if (!basic) throw new Error("No Basic Note Type");
  const { noteId } = data(
    await createCollectionNote(collectionOf(db, "learner"), {
      deckId: defaultDeckId,
      noteTypeId: basic.id,
      fields: { Front: "Question", Back: "Answer" },
      tags: [],
    }),
  );
  const snapshot = data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin));
  const cardId = snapshot.cards.find((card) => card.noteId === noteId)?.id;
  if (!cardId) throw new Error("No Card");
  return { db, noteId, cardId, defaultDeckId, defaultPresetId, cursor: snapshot.cursor };
}

type Setup = Awaited<ReturnType<typeof setup>>;

function run({ db, cursor }: Setup, command: DomainCommand) {
  const result = executeCollectionCommand(
    db,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      collectionId: cursor.collectionId,
      operationId: crypto.randomUUID(),
      command,
    },
    { actorUserId: "learner" },
  );
  if (!result.ok) throw new Error(result.message);
}

function pull({ db }: Setup, from: CollectionCursor, version = COLLECTION_PULL_VERSION) {
  const changes = data(getUserCollectionChanges(collectionOf(db, "learner"), from, version));
  if (changes.kind !== "changes") throw new Error("Pull required a reseed");
  return changes;
}

function ids(rows: { readonly upserts: readonly { readonly id: string }[] }) {
  return rows.upserts.map(({ id }) => id).sort();
}

test("a Deck created online arrives in the next pull", async () => {
  const setupState = await setup();
  run(setupState, {
    type: "deck.create",
    payload: {
      id: "deck-spanish",
      parentDeckId: null,
      name: "Spanish",
      presetId: setupState.defaultPresetId,
    },
  });
  const changes = pull(setupState, setupState.cursor);
  expect(changes.decks.upserts).toEqual([
    expect.objectContaining({ id: "deck-spanish", name: "Spanish", parentDeckId: null }),
  ]);
  expect(changes.decks.deletedIds).toEqual([]);
});

test("Card Trash, Card restore, and Note restore pull the restored rows", async () => {
  const setupState = await setup();
  const { cursor, noteId, cardId } = setupState;
  run(setupState, { type: "card.trash", payload: { id: cardId } });
  const trashed = pull(setupState, cursor);
  expect(trashed.cards.upserts).toEqual([
    expect.objectContaining({ id: cardId, trashReason: "manual" }),
  ]);
  expect(trashed.notes.upserts).toEqual([]);

  run(setupState, { type: "card.restore", payload: { id: cardId } });
  const restored = pull(setupState, trashed.cursor);
  expect(restored.cards.upserts).toEqual([
    expect.objectContaining({ id: cardId, trashedAt: null }),
  ]);

  run(setupState, { type: "note.trash", payload: { id: noteId } });
  const noteTrashed = pull(setupState, restored.cursor);
  run(setupState, { type: "note.restore", payload: { id: noteId } });
  const noteRestored = pull(setupState, noteTrashed.cursor);
  expect(noteRestored.notes.upserts).toEqual([
    expect.objectContaining({ id: noteId, trashedAt: null }),
  ]);
  expect(noteRestored.cards.upserts).toEqual([
    expect.objectContaining({ id: cardId, trashedAt: null }),
  ]);
});

test("restoring a Card also pulls the parent Note it reactivates", async () => {
  const setupState = await setup();
  const { cursor, noteId, cardId } = setupState;
  run(setupState, { type: "note.trash", payload: { id: noteId } });
  const trashed = pull(setupState, cursor);
  run(setupState, { type: "card.restore", payload: { id: cardId } });
  const restored = pull(setupState, trashed.cursor);
  expect(restored.notes.upserts).toEqual([
    expect.objectContaining({ id: noteId, trashedAt: null }),
  ]);
});

test("Media Asset uploads and deletions pull their metadata", async () => {
  const setupState = await setup();
  const { db, cursor } = setupState;
  const stored = await storeMediaAsset(db, {
    id: "asset-sound",
    collectionId: cursor.collectionId,
    actorUserId: "learner",
    originalFilename: "sound.wav",
    mimeType: "audio/wav",
    bytes: new TextEncoder().encode("hello"),
    maxBytes: 1024,
  });
  if (!stored.ok) throw new Error("Upload failed");
  const uploaded = pull(setupState, cursor);
  expect(uploaded.mediaAssets).toEqual({
    upserts: [expect.objectContaining({ id: "asset-sound", byteSize: 5 })],
    deletedIds: [],
  });
  run(setupState, { type: "media_asset.delete", payload: { id: "asset-sound" } });
  expect(pull(setupState, uploaded.cursor).mediaAssets).toEqual({
    upserts: [],
    deletedIds: ["asset-sound"],
  });
});

test("an older shell that cannot apply Deck rows reseeds instead of skipping them", async () => {
  const setupState = await setup();
  const { db, cursor, noteId } = setupState;
  run(setupState, { type: "note.trash", payload: { id: noteId } });
  // Notes, Cards, and Tags still pull in the original format.
  expect(data(getUserCollectionChanges(collectionOf(db, "learner"), cursor))).toMatchObject({
    kind: "changes",
  });
  run(setupState, {
    type: "deck.create",
    payload: {
      id: "deck-new",
      parentDeckId: null,
      name: "New",
      presetId: setupState.defaultPresetId,
    },
  });
  expect(data(getUserCollectionChanges(collectionOf(db, "learner"), cursor))).toEqual({
    kind: "reseed-required",
  });
  expect(pull(setupState, cursor).notes.upserts).toEqual([
    expect.objectContaining({ id: noteId, trashedAt: expect.any(Number) }),
  ]);
});

test("Deck Trash and restore pull the subtree with its Cards and Notes", async () => {
  const setupState = await setup();
  const { db, cursor, defaultPresetId, noteId: survivorNoteId } = setupState;
  for (const [id, parentDeckId] of [
    ["deck-a", null],
    ["deck-b", "deck-a"],
  ] as const) {
    run(setupState, {
      type: "deck.create",
      payload: { id, parentDeckId, name: id, presetId: defaultPresetId },
    });
  }
  const basic = data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin)).noteTypes.find(
    ({ builtInKind }) => builtInKind === "basic",
  );
  if (!basic) throw new Error("No Basic Note Type");
  const { noteId } = data(
    await createCollectionNote(collectionOf(db, "learner"), {
      deckId: "deck-b",
      noteTypeId: basic.id,
      fields: { Front: "Nested", Back: "Answer" },
      tags: [],
    }),
  );
  const before = pull(setupState, cursor);
  const cardId = before.cards.upserts.find((card) => card.noteId === noteId)?.id;
  run(setupState, { type: "deck.trash", payload: { id: "deck-a" } });
  const trashed = pull(setupState, before.cursor);
  expect(ids(trashed.decks)).toEqual(["deck-a", "deck-b"]);
  expect(trashed.decks.upserts.every((deck) => deck.trashedAt !== null)).toBe(true);
  expect(trashed.cards.upserts).toEqual([
    expect.objectContaining({ id: cardId, trashReason: "deck" }),
  ]);
  // Only the Note that lost its last active Card changes.
  expect(ids(trashed.notes)).toEqual([noteId]);
  expect(ids(trashed.notes)).not.toContain(survivorNoteId);

  run(setupState, { type: "deck.restore", payload: { id: "deck-a" } });
  const restored = pull(setupState, trashed.cursor);
  expect(restored.decks.upserts.map(({ trashedAt }) => trashedAt)).toEqual([null, null]);
  expect(restored.cards.upserts).toEqual([
    expect.objectContaining({ id: cardId, trashedAt: null, trashReason: null }),
  ]);
  expect(restored.notes.upserts).toEqual([
    expect.objectContaining({ id: noteId, trashedAt: null }),
  ]);
});

test("Deck Preset and Collection preference changes pull their rows", async () => {
  const setupState = await setup();
  const { cursor, defaultDeckId, defaultPresetId } = setupState;
  run(setupState, {
    type: "deck_preset.create",
    payload: { id: "preset-slow", name: "Slow", config: DEFAULT_DECK_PRESET_CONFIG },
  });
  run(setupState, {
    type: "deck.update",
    payload: { id: defaultDeckId, presetId: "preset-slow" },
  });
  const assigned = pull(setupState, cursor);
  run(setupState, {
    type: "deck_preset.update",
    payload: { id: "preset-slow", name: "Slower" },
  });
  const renamed = pull(setupState, assigned.cursor);
  expect(renamed.deckPresets.upserts).toEqual([
    expect.objectContaining({ id: "preset-slow", name: "Slower" }),
  ]);
  expect(renamed.collection.revision).toBe(renamed.cursor.revision);

  run(setupState, {
    type: "deck_preset.reschedule_cards",
    payload: { presetId: "preset-slow", mode: "memory_state" },
  });
  run(setupState, { type: "deck_preset.delete", payload: { id: "preset-slow" } });
  const deleted = pull(setupState, renamed.cursor);
  expect(deleted.deckPresets).toEqual({ upserts: [], deletedIds: ["preset-slow"] });
  expect(deleted.decks.upserts).toEqual([
    expect.objectContaining({ id: defaultDeckId, presetId: defaultPresetId }),
  ]);

  run(setupState, {
    type: "collection.update_preferences",
    payload: { timezone: "America/New_York", dayRolloverHour: 2 },
  });
  const preferences = pull(setupState, deleted.cursor);
  expect(preferences.collection).toMatchObject({
    timezone: "America/New_York",
    dayRolloverHour: 2,
    revision: preferences.cursor.revision,
  });
});

test("Deck edits pull the changed Decks without a reseed", async () => {
  const setupState = await setup();
  const { cursor, defaultDeckId, defaultPresetId } = setupState;
  for (const [id, parentDeckId] of [
    ["deck-parent", null],
    ["deck-child", "deck-parent"],
  ] as const) {
    run(setupState, {
      type: "deck.create",
      payload: { id, parentDeckId, name: id, presetId: defaultPresetId },
    });
  }
  run(setupState, {
    type: "deck_preset.create",
    payload: { id: "preset-fast", name: "Fast", config: DEFAULT_DECK_PRESET_CONFIG },
  });
  const created = pull(setupState, cursor).cursor;
  run(setupState, { type: "deck.rename", payload: { id: "deck-child", name: "Renamed" } });
  run(setupState, {
    type: "deck.move",
    payload: { id: defaultDeckId, parentDeckId: "deck-parent" },
  });
  run(setupState, {
    type: "deck.update",
    payload: { id: "deck-parent", overrides: { desiredRetention: 0.8 } },
  });
  run(setupState, {
    type: "deck.apply_preset_to_subdecks",
    payload: { id: "deck-parent", presetId: "preset-fast" },
  });
  run(setupState, { type: "deck.unbury", payload: { id: "deck-parent" } });
  const changes = pull(setupState, created);
  expect(ids(changes.decks)).toEqual([defaultDeckId, "deck-child", "deck-parent"].sort());
  expect(changes.decks.upserts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: "deck-child", name: "Renamed", presetId: "preset-fast" }),
      expect.objectContaining({ id: defaultDeckId, parentDeckId: "deck-parent" }),
      expect.objectContaining({
        id: "deck-parent",
        presetId: "preset-fast",
        overrides: { desiredRetention: 0.8 },
      }),
    ]),
  );
});

test("a Home Deck change pulls the moved Cards without a reseed", async () => {
  const setupState = await setup();
  const { cursor, cardId, defaultPresetId } = setupState;
  run(setupState, {
    type: "deck.create",
    payload: { id: "deck-other", parentDeckId: null, name: "Other", presetId: defaultPresetId },
  });
  const created = pull(setupState, cursor).cursor;
  run(setupState, {
    type: "card.bulk_change_home_deck",
    payload: { cardIds: [cardId], targetDeckId: "deck-other" },
  });
  const changes = pull(setupState, created);
  expect(changes.cards.upserts).toEqual([
    expect.objectContaining({ id: cardId, deckId: "deck-other" }),
  ]);
  expect(changes.notes.upserts).toEqual([]);
});

test("an offline Note change still applies and recovers across online Deck and preference edits", async () => {
  const setupState = await setup();
  const { db, cursor, noteId, defaultPresetId } = setupState;
  if (!cursor.syncEpoch) throw new Error("No sync history");
  run(setupState, {
    type: "deck.create",
    payload: { id: "deck-other", parentDeckId: null, name: "Other", presetId: defaultPresetId },
  });
  run(setupState, { type: "collection.update_preferences", payload: { dayRolloverHour: 3 } });
  const edit: PendingNoteChange = {
    version: 2,
    operationId: "offline-front",
    collectionId: cursor.collectionId,
    syncEpoch: cursor.syncEpoch,
    baseRevision: cursor.revision,
    command: {
      type: "note.offline_change",
      payload: {
        id: noteId,
        change: { kind: "field", fieldName: "Front", before: "Question", value: "Offline" },
        dependsOn: [],
        resolution: false,
      },
    },
  };
  expect(
    data(reseedUserCollection(collectionOf(db, "learner"), origin, { ...cursor, pending: [edit] }))
      .replayable,
  ).toEqual([edit.operationId]);
  expect(applyUserOfflineChange(collectionOf(db, "learner"), edit)).toMatchObject({ ok: true });
});

const schedulingCommands: readonly {
  readonly type: DomainCommand["type"];
  readonly command: (cardId: string, scheduling: SchedulingState) => DomainCommand;
  readonly addsReviews: boolean;
}[] = [
  {
    type: "card.update_scheduling",
    command: (id, scheduling) => ({
      type: "card.update_scheduling",
      payload: { id, scheduling: { ...scheduling, suspended: true } },
    }),
    addsReviews: false,
  },
  {
    type: "card.batch_update_scheduling",
    command: (id, scheduling) => ({
      type: "card.batch_update_scheduling",
      payload: { updates: [{ id, scheduling: { ...scheduling, suspended: true } }] },
    }),
    addsReviews: false,
  },
  {
    type: "card.set_due_date",
    command: (id) => ({
      type: "card.set_due_date",
      payload: { cardIds: [id], minOffsetDays: 3, maxOffsetDays: 3, updateInterval: false },
    }),
    addsReviews: true,
  },
  {
    type: "card.reset",
    command: (id) => ({
      type: "card.reset",
      payload: { cardIds: [id], restoreNewPosition: false, resetCounts: true },
    }),
    addsReviews: true,
  },
  {
    type: "card.bulk_set_state",
    command: (id) => ({
      type: "card.bulk_set_state",
      payload: { cardIds: [id], action: "suspend" },
    }),
    addsReviews: false,
  },
];

function instanceCard(state: Setup, cardId: string) {
  const snapshot = data(getUserCollectionSnapshot(collectionOf(state.db, "learner"), origin));
  const card = snapshot.cards.find(({ id }) => id === cardId);
  if (!card) throw new Error("No Card");
  return { card, snapshot };
}

for (const { type, command, addsReviews } of schedulingCommands) {
  test(`${type} pulls the changed Card without a reseed`, async () => {
    const state = await setup();
    const { cursor, cardId } = state;
    // Reset only changes a Card that has been scheduled, so put it in a review state first.
    if (type === "card.reset") {
      run(state, {
        type: "card.set_due_date",
        payload: { cardIds: [cardId], minOffsetDays: 3, maxOffsetDays: 3, updateInterval: false },
      });
    }
    const start = type === "card.reset" ? pull(state, cursor).cursor : cursor;
    const seeded = instanceCard(state, cardId).card;
    run(state, command(cardId, seeded.scheduling));

    for (const version of [COLLECTION_PULL_VERSION, LEGACY_COLLECTION_PULL_VERSION]) {
      const changes = pull(state, start, version);
      const { card, snapshot } = instanceCard(state, cardId);
      expect(card.scheduling).not.toEqual(seeded.scheduling);
      expect(changes.cards.upserts).toEqual([card]);
      expect(changes.cards.deletedIds).toEqual([]);
      expect(changes.notes).toEqual({ upserts: [], deletedIds: [] });
      expect(changes.tags).toEqual({ upserts: [], deletedIds: [] });
      expect(changes.decks).toEqual({ upserts: [], deletedIds: [] });
      expect(changes.deckPresets).toEqual({ upserts: [], deletedIds: [] });
      expect(changes.mediaAssets).toEqual({ upserts: [], deletedIds: [] });
      if (addsReviews) {
        expect(changes.todayStats).toEqual(snapshot.todayStats);
        expect(snapshot.studyUsage).toBeDefined();
        expect(changes.studyUsage as unknown).toEqual(snapshot.studyUsage);
      }
    }
  });
}

function checkpoint(cursor: CollectionCursor, operationId: string): PendingChangeCheckpoint {
  if (!cursor.syncEpoch) throw new Error("No sync history");
  return {
    operationId,
    collectionId: cursor.collectionId,
    syncEpoch: cursor.syncEpoch,
    baseRevision: cursor.revision,
  };
}

function noteChange(cursor: CollectionCursor, noteId: string, resolution: boolean) {
  return {
    ...checkpoint(cursor, resolution ? "resolved-note" : "note-change"),
    version: 2,
    command: {
      type: "note.offline_change",
      payload: {
        id: noteId,
        change: { kind: "field", fieldName: "Front", before: "Question", value: "Offline" },
        dependsOn: [],
        resolution,
      },
    },
  } satisfies PendingNoteChange;
}

for (const { type, command } of schedulingCommands) {
  test(`after ${type}, reseed replays a complete-history change but not a current-revision one`, async () => {
    const state = await setup();
    const { db, cursor, noteId, cardId } = state;
    const edit = noteChange(cursor, noteId, false);
    const resolved = noteChange(cursor, noteId, true);
    const legacyEdit = {
      ...checkpoint(cursor, "legacy-edit"),
      version: 1,
      dependsOn: [],
      command: {
        type: "note.edit_field",
        payload: { id: noteId, fieldName: "Back", value: "Offline" },
      },
    } as const;
    const rename = {
      ...checkpoint(cursor, "rename"),
      version: 7,
      command: {
        type: "deck.offline_change",
        payload: {
          id: state.defaultDeckId,
          change: { kind: "rename", before: "Default", name: "Renamed" },
          dependsOn: [],
        },
      },
    } satisfies PendingDeckChange;
    const upload = {
      ...checkpoint(cursor, "upload"),
      version: OFFLINE_MEDIA_UPLOAD_VERSION,
      command: {
        type: "media_asset.create",
        payload: {
          id: "offline-asset",
          originalFilename: "a.png",
          mimeType: "image/png",
          byteSize: 1,
          sha256: "0".repeat(64),
          isStaticTemplateAsset: false,
        },
      },
    } satisfies PendingMediaUpload;

    run(state, command(cardId, instanceCard(state, cardId).card.scheduling));

    const recovery = data(
      reseedUserCollection(collectionOf(db, "learner"), origin, {
        ...cursor,
        pending: [edit, resolved, legacyEdit, rename, upload],
      }),
    );
    expect(recovery.replayable).toEqual([edit.operationId, rename.operationId, upload.operationId]);
  });
}
