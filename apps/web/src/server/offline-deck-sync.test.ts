import { afterEach, expect, test } from "bun:test";
import {
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  migrateDatabase,
  openDatabase,
  user,
} from "@openstudy/db";
import {
  COLLECTION_PULL_VERSION,
  type CollectionCursor,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  type DomainCommand,
  type OfflineDeckChange,
  type PendingDeckChange,
  type PendingNoteAuthoring,
} from "@openstudy/domain";
import { getUserCollectionSnapshot, reseedUserCollection } from "./collection-snapshot-service";
import { applyUserOfflineChange, getUserCollectionChanges } from "./collection-sync-service";
import { collectionOf, createTempDirTracker } from "./test-helpers";

const origin = "https://openstudy.test";
const dirs = createTempDirTracker("openstudy-offline-deck-");
const connections: ReturnType<typeof openDatabase>[] = [];

afterEach(() => {
  for (const connection of connections.splice(0)) connection.close();
  dirs.cleanup();
});

function data<T>(result: { ok: true; data: T } | { ok: false; error: string }): T {
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

function setup() {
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
  const snapshot = () => data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin));
  return { db, defaultDeckId, defaultPresetId, snapshot, cursor: snapshot().cursor };
}

type Setup = ReturnType<typeof setup>;

function deckChange(
  cursor: CollectionCursor,
  operationId: string,
  id: string,
  change: OfflineDeckChange,
  dependsOn: string[] = [],
): PendingDeckChange {
  if (!cursor.syncEpoch) throw new Error("Missing sync epoch");
  return {
    version: 7,
    operationId,
    collectionId: cursor.collectionId,
    baseRevision: cursor.revision,
    syncEpoch: cursor.syncEpoch,
    command: { type: "deck.offline_change", payload: { id, change, dependsOn } },
  };
}

/** Another device writing through the ordinary online commands. */
function online({ db, cursor }: Setup, command: DomainCommand) {
  const result = executeCollectionCommand(
    db,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      collectionId: cursor.collectionId,
      operationId: crypto.randomUUID(),
      baseRevision: null,
      command,
    },
    { actorUserId: "learner" },
  );
  if (!result.ok) throw new Error(result.message);
}

function deckRows(env: Setup) {
  return new Map(env.snapshot().decks.map((deck) => [deck.id, deck]));
}

test("nested offline Decks keep their device IDs and pull back as canonical Deck rows", () => {
  const env = setup();
  const { cursor, defaultPresetId } = env;
  const parent = deckChange(cursor, "create-languages", "deck-languages", {
    kind: "create",
    parentDeckId: null,
    name: "Languages",
    presetId: defaultPresetId,
  });
  const child = deckChange(
    cursor,
    "create-spanish",
    "deck-spanish",
    { kind: "create", parentDeckId: "deck-languages", name: "Spanish", presetId: defaultPresetId },
    ["create-languages"],
  );

  expect(applyUserOfflineChange(collectionOf(env.db, "learner"), parent).ok).toBe(true);
  expect(applyUserOfflineChange(collectionOf(env.db, "learner"), child).ok).toBe(true);

  const pull = data(
    getUserCollectionChanges(collectionOf(env.db, "learner"), cursor, COLLECTION_PULL_VERSION),
  );
  if (pull.kind !== "changes") throw new Error("Expected incremental changes");
  expect(
    pull.decks.upserts.map(({ id, name, parentDeckId, presetId }) => ({
      id,
      name,
      parentDeckId,
      presetId,
    })),
  ).toEqual([
    { id: "deck-languages", name: "Languages", parentDeckId: null, presetId: defaultPresetId },
    {
      id: "deck-spanish",
      name: "Spanish",
      parentDeckId: "deck-languages",
      presetId: defaultPresetId,
    },
  ]);
});

function createOnline(env: Setup, id: string, name: string, parentDeckId: string | null = null) {
  online(env, {
    type: "deck.create",
    payload: { id, name, parentDeckId, presetId: env.defaultPresetId },
  });
}

test("a parent change from another device is a conflict until the device applies its move against the current parent", () => {
  const env = setup();
  createOnline(env, "deck-a", "A");
  createOnline(env, "deck-b", "B");
  createOnline(env, "deck-c", "C");
  createOnline(env, "deck-c-child", "Child", "deck-c");
  const checkpoint = env.snapshot().cursor;
  online(env, { type: "deck.move", payload: { id: "deck-c", parentDeckId: "deck-b" } });
  const before = env.snapshot().decks;

  const move = deckChange(checkpoint, "move-c", "deck-c", {
    kind: "move",
    before: null,
    parentDeckId: "deck-a",
  });
  expect(applyUserOfflineChange(collectionOf(env.db, "learner"), move)).toMatchObject({
    ok: false,
    status: 409,
    code: "OFFLINE_DECK_CONFLICT",
    currentRevision: checkpoint.revision + 1,
  });
  expect(env.snapshot().decks).toEqual(before);

  const resolved = deckChange(env.snapshot().cursor, "move-c-again", "deck-c", {
    kind: "move",
    before: "deck-b",
    parentDeckId: "deck-a",
  });
  expect(applyUserOfflineChange(collectionOf(env.db, "learner"), resolved).ok).toBe(true);
  const decks = deckRows(env);
  expect(decks.get("deck-c")?.parentDeckId).toBe("deck-a");
  // The subtree moves with its root in the same command.
  expect(decks.get("deck-c-child")?.parentDeckId).toBe("deck-c");
});

test("a move that would now create a cycle on the Instance is a conflict, not a partial move", () => {
  const env = setup();
  createOnline(env, "deck-a", "A");
  createOnline(env, "deck-b", "B");
  const checkpoint = env.snapshot().cursor;
  online(env, { type: "deck.move", payload: { id: "deck-b", parentDeckId: "deck-a" } });
  const before = env.snapshot().decks;

  const move = deckChange(checkpoint, "move-a", "deck-a", {
    kind: "move",
    before: null,
    parentDeckId: "deck-b",
  });
  expect(applyUserOfflineChange(collectionOf(env.db, "learner"), move)).toMatchObject({
    ok: false,
    code: "OFFLINE_DECK_CONFLICT",
  });
  expect(env.snapshot().decks).toEqual(before);
});

test("a rename merges with an unrelated move but conflicts with a rename on another device", () => {
  const env = setup();
  createOnline(env, "deck-a", "A");
  createOnline(env, "deck-b", "B");
  const checkpoint = env.snapshot().cursor;
  online(env, { type: "deck.move", payload: { id: "deck-a", parentDeckId: "deck-b" } });

  const rename = deckChange(checkpoint, "rename-a", "deck-a", {
    kind: "rename",
    before: "A",
    name: "Alpha",
  });
  expect(applyUserOfflineChange(collectionOf(env.db, "learner"), rename).ok).toBe(true);
  expect(deckRows(env).get("deck-a")).toMatchObject({ name: "Alpha", parentDeckId: "deck-b" });

  online(env, { type: "deck.rename", payload: { id: "deck-b", name: "Beta" } });
  const stale = deckChange(checkpoint, "rename-b", "deck-b", {
    kind: "rename",
    before: "B",
    name: "Bravo",
  });
  expect(applyUserOfflineChange(collectionOf(env.db, "learner"), stale)).toMatchObject({
    ok: false,
    code: "OFFLINE_DECK_CONFLICT",
  });
  expect(deckRows(env).get("deck-b")?.name).toBe("Beta");
});

test("a subdeck under a parent trashed on another device conflicts, and dependents need verified receipts", () => {
  const env = setup();
  createOnline(env, "deck-a", "A");
  const checkpoint = env.snapshot().cursor;
  online(env, { type: "deck.trash", payload: { id: "deck-a" } });

  const child = deckChange(checkpoint, "create-child", "deck-child", {
    kind: "create",
    parentDeckId: "deck-a",
    name: "Child",
    presetId: env.defaultPresetId,
  });
  expect(applyUserOfflineChange(collectionOf(env.db, "learner"), child)).toMatchObject({
    ok: false,
    code: "OFFLINE_DECK_CONFLICT",
  });

  const grandchild = deckChange(
    checkpoint,
    "create-grandchild",
    "deck-grandchild",
    {
      kind: "create",
      parentDeckId: "deck-child",
      name: "Grandchild",
      presetId: env.defaultPresetId,
    },
    ["create-child"],
  );
  expect(applyUserOfflineChange(collectionOf(env.db, "learner"), grandchild)).toMatchObject({
    ok: false,
    code: "OFFLINE_DEPENDENCY_UNVERIFIED",
  });
  expect(deckRows(env).has("deck-child")).toBe(false);
});

test("a Note created offline in an offline-created Deck replays after the Deck's verified receipt", () => {
  const env = setup();
  const { cursor } = env;
  const basic = env.snapshot().noteTypes.find(({ builtInKind }) => builtInKind === "basic");
  if (!basic || !cursor.syncEpoch) throw new Error("No Basic Note Type");
  const template = basic.cardTemplates[0];
  if (!template) throw new Error("No Card template");
  const create = deckChange(cursor, "create-deck", "deck-new", {
    kind: "create",
    parentDeckId: null,
    name: "New",
    presetId: env.defaultPresetId,
  });
  const note: PendingNoteAuthoring = {
    version: 3,
    operationId: "author-note",
    collectionId: cursor.collectionId,
    baseRevision: cursor.revision,
    syncEpoch: cursor.syncEpoch,
    command: {
      type: "note.offline_author",
      payload: {
        id: "note-new",
        noteTypeId: basic.id,
        noteTypeName: basic.name,
        noteTypeUpdatedAt: basic.updatedAt,
        fields: { Front: "Hola", Back: "Hello" },
        tags: [],
        cards: [{ id: "card-new", generationKey: template.id, deckId: "deck-new" }],
        transitions: [],
        dependsOn: ["create-deck"],
        intent: { kind: "create", deckId: "deck-new" },
      },
    },
  };
  expect(applyUserOfflineChange(collectionOf(env.db, "learner"), note)).toMatchObject({
    ok: false,
    code: "OFFLINE_DEPENDENCY_UNVERIFIED",
  });
  expect(applyUserOfflineChange(collectionOf(env.db, "learner"), create).ok).toBe(true);
  expect(applyUserOfflineChange(collectionOf(env.db, "learner"), note).ok).toBe(true);
  expect(env.snapshot().cards.find(({ id }) => id === "card-new")?.deckId).toBe("deck-new");
});

test("a lost acknowledgement replays the receipt, and recovery verifies it instead of creating twice", () => {
  const env = setup();
  const create = deckChange(env.cursor, "create-x", "deck-x", {
    kind: "create",
    parentDeckId: null,
    name: "X",
    presetId: env.defaultPresetId,
  });
  const first = applyUserOfflineChange(collectionOf(env.db, "learner"), create);
  const retry = applyUserOfflineChange(collectionOf(env.db, "learner"), create);
  if (!first.ok || !retry.ok) throw new Error("Expected receipts");
  expect(retry.receipt).toMatchObject({ operationId: "create-x", replayed: true });
  expect(env.snapshot().decks.filter(({ id }) => id === "deck-x")).toHaveLength(1);

  const unsent = deckChange(env.cursor, "rename-x", "deck-x", {
    kind: "rename",
    before: "X",
    name: "Xylophone",
  });
  const recovery = data(
    reseedUserCollection(collectionOf(env.db, "learner"), origin, {
      collectionId: env.cursor.collectionId,
      syncEpoch: env.cursor.syncEpoch,
      pending: [create, unsent],
    }),
  );
  expect(recovery.verified.map(({ operationId }) => operationId)).toEqual(["create-x"]);
  expect(recovery.replayable).toEqual(["rename-x"]);
});
