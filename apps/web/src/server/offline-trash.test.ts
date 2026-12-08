import { afterEach, expect, test } from "bun:test";
import {
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  getCollectionTrash,
  migrateDatabase,
  openDatabase,
  user,
} from "@openstudy/db";
import {
  COLLECTION_PULL_VERSION,
  type CollectionCursor,
  type CollectionSnapshot,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  type OfflineTrashChange,
  type PendingNoteChange,
  type PendingTrashChange,
} from "@openstudy/domain";
import {
  type OfflineSyncLedger,
  projectPendingReplica,
  revalidateReseed,
} from "../offline/sync-ledger";
import { buildOfflineTrash } from "../offline/trash-view";
import { createCollectionDeck, createCollectionNote } from "./collection-service";
import { getUserCollectionSnapshot, reseedUserCollection } from "./collection-snapshot-service";
import { applyUserOfflineChange, getUserCollectionChanges } from "./collection-sync-service";
import { createTempDirTracker } from "./test-helpers";
import {
  purgeCollectionTrashItems,
  restoreCollectionCard,
  trashCollectionCard,
  trashCollectionDeck,
  trashCollectionNote,
} from "./trash-service";

const origin = "https://openstudy.test";
const dirs = createTempDirTracker("openstudy-offline-trash-");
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
  const { defaultDeckId } = ensureUserCollectionSeeded(db, "learner", {
    timezone: "UTC",
    dayRolloverHour: 4,
  });
  const initial = data(getUserCollectionSnapshot(db, "learner", origin));
  const basic = initial.noteTypes.find(({ builtInKind }) => builtInKind === "basic");
  if (!basic) throw new Error("No Basic Note Type");
  const { deckId } = data(createCollectionDeck(db, "learner", { name: "Biology" }));
  const { noteId } = data(
    await createCollectionNote(db, "learner", {
      deckId,
      noteTypeId: basic.id,
      fields: { Front: "Cell", Back: "Unit of life" },
      tags: ["zoology", "Anatomy"],
    }),
  );
  const snapshot = () => data(getUserCollectionSnapshot(db, "learner", origin));
  const cardId = snapshot().cards.find((card) => card.noteId === noteId)?.id;
  if (!cardId) throw new Error("No Card");
  return { db, defaultDeckId, deckId, noteId, cardId, snapshot };
}

let operation = 0;
function offlineTrash(
  cursor: CollectionCursor,
  change: OfflineTrashChange,
  dependsOn: readonly string[] = [],
): PendingTrashChange {
  const { collectionId, revision: baseRevision, syncEpoch } = cursor;
  if (!syncEpoch) throw new Error("No sync epoch");
  operation += 1;
  return {
    version: 6,
    operationId: `trash-op-${operation}`,
    collectionId,
    baseRevision,
    syncEpoch,
    command: { type: "trash.offline_change", payload: { change, dependsOn } },
  };
}

function find<T extends { readonly id: string }>(rows: readonly T[], id: string): T | undefined {
  return rows.find((row) => row.id === id);
}

function trashedState(
  snapshot: CollectionSnapshot,
  ids: { deckId: string; noteId: string; cardId: string },
) {
  return {
    deck: find(snapshot.decks, ids.deckId)?.trashedAt !== null,
    note: find(snapshot.notes, ids.noteId)?.trashedAt !== null,
    card: find(snapshot.cards, ids.cardId)?.trashReason ?? null,
  };
}

test("an offline Deck delete and restore replay once and pull as canonical rows", async () => {
  const { db, deckId, noteId, cardId, snapshot } = await setup();
  const seeded = snapshot().cursor;
  const trash = offlineTrash(seeded, { kind: "trash_deck", id: deckId });
  // Restore was authored offline after the delete, from the same checkpoint.
  const restore = offlineTrash(seeded, { kind: "restore_deck", id: deckId }, [trash.operationId]);

  const trashed = applyUserOfflineChange(db, "learner", trash);
  expect(trashed.ok).toBe(true);
  expect(trashedState(snapshot(), { deckId, noteId, cardId })).toEqual({
    deck: true,
    note: true,
    card: "deck",
  });
  const pull = data(getUserCollectionChanges(db, "learner", seeded, COLLECTION_PULL_VERSION));
  if (pull.kind !== "changes") throw new Error("Expected canonical changes");
  expect(pull.decks.upserts.map(({ id }) => id)).toEqual([deckId]);
  expect(pull.cards.upserts.map(({ id }) => id)).toEqual([cardId]);
  expect(pull.notes.upserts.map(({ id }) => id)).toEqual([noteId]);

  expect(applyUserOfflineChange(db, "learner", restore).ok).toBe(true);
  expect(trashedState(snapshot(), { deckId, noteId, cardId })).toEqual({
    deck: false,
    note: false,
    card: null,
  });
  const revision = snapshot().cursor.revision;
  const retried = applyUserOfflineChange(db, "learner", trash);
  expect(retried.ok && retried.receipt?.replayed).toBe(true);
  expect(snapshot().cursor.revision).toBe(revision);
});

function trashShape(snapshot: CollectionSnapshot) {
  const shape = (rows: readonly { id: string; trashedAt: number | null }[]) =>
    Object.fromEntries(rows.map((row) => [row.id, row.trashedAt !== null]));
  return {
    decks: shape(snapshot.decks),
    parents: Object.fromEntries(snapshot.decks.map((deck) => [deck.id, deck.parentDeckId])),
    notes: shape(snapshot.notes),
    cards: Object.fromEntries(
      snapshot.cards.map((card) => [
        card.id,
        { trashed: card.trashedAt !== null, reason: card.trashReason, deckId: card.deckId },
      ]),
    ),
  };
}

async function hierarchySetup() {
  const base = await setup();
  const { db, defaultDeckId, deckId, snapshot } = base;
  const { deckId: childId } = data(
    createCollectionDeck(db, "learner", { name: "Cells", parentDeckId: deckId }),
  );
  const reversed = snapshot().noteTypes.find(({ builtInKind }) => builtInKind === "basic_reversed");
  if (!reversed) throw new Error("No reversed Note Type");
  const { noteId: splitNoteId } = data(
    await createCollectionNote(db, "learner", {
      deckId: childId,
      noteTypeId: reversed.id,
      fields: { Front: "Mitosis", Back: "Division" },
      tags: [],
    }),
  );
  const [survivor] = snapshot().cards.filter(({ noteId }) => noteId === splitNoteId);
  if (!survivor) throw new Error("No Sibling");
  const moved = executeCollectionCommand(db, {
    schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
    operationId: "move-sibling",
    collectionId: snapshot().collection.id,
    command: {
      type: "card.bulk_change_home_deck",
      payload: { cardIds: [survivor.id], targetDeckId: defaultDeckId },
    },
  });
  if (!moved.ok) throw new Error(moved.message);
  return { ...base, childId, splitNoteId };
}

test.each([
  ["delete a Deck subtree, keeping Notes with surviving Siblings", "trash-parent"],
  ["restore a child Deck to the root while its parent stays in Trash", "restore-child"],
  ["restore a Note into a chosen Home Deck", "restore-note"],
  ["delete and restore a Card, reactivating its Note", "card-round-trip"],
] as const)("the local overlay matches the Instance when you %s", async (_name, scenario) => {
  const env = await hierarchySetup();
  const { db, defaultDeckId, deckId, childId, noteId, cardId, snapshot } = env;
  if (scenario !== "trash-parent") data(trashCollectionDeck(db, "learner", { deckId }));
  if (scenario === "card-round-trip") {
    data(restoreCollectionCard(db, "learner", { cardId, targetDeckId: defaultDeckId }));
    data(trashCollectionNote(db, "learner", { noteId }));
  }
  const seeded = snapshot();
  const plans: Record<typeof scenario, OfflineTrashChange[]> = {
    "trash-parent": [{ kind: "trash_deck", id: deckId }],
    "restore-child": [{ kind: "restore_deck", id: childId }],
    "restore-note": [{ kind: "restore_note", id: noteId, targetDeckId: defaultDeckId }],
    "card-round-trip": [
      { kind: "restore_card", id: cardId, targetDeckId: null },
      { kind: "trash_card", id: cardId },
      { kind: "restore_card", id: cardId, targetDeckId: null },
    ],
  };
  const pending = plans[scenario].map((change) => offlineTrash(seeded.cursor, change));
  const ledger: OfflineSyncLedger = {
    pending: pending.map((edit, index) => ({
      id: edit.operationId,
      edit,
      requires: pending.slice(0, index).map(({ operationId }) => operationId),
      releasesDependents: true,
    })),
    verified: [],
  };
  const local = projectPendingReplica(seeded, ledger);
  expect(local.skipped.size).toBe(0);
  for (const [index, edit] of pending.entries()) {
    const dependsOn = pending.slice(0, index).map(({ operationId }) => operationId);
    const result = applyUserOfflineChange(db, "learner", {
      ...edit,
      command: { ...edit.command, payload: { ...edit.command.payload, dependsOn } },
    });
    if (!result.ok) throw new Error(result.error);
  }
  expect(trashShape(local.snapshot)).toEqual(trashShape(snapshot()));
  expect(trashShape(local.snapshot)).not.toEqual(trashShape(seeded));
});

test("a Deck already in Trash keeps its Trash time when the overlay trashes its parent", async () => {
  const { db, deckId, childId, snapshot } = await hierarchySetup();
  data(trashCollectionDeck(db, "learner", { deckId: childId }));
  const seeded = snapshot();
  const child = find(seeded.decks, childId);
  if (!child?.trashedAt) throw new Error("Child Deck not in Trash");
  const NOW = child.trashedAt + 60_000;
  const trash = offlineTrash(seeded.cursor, { kind: "trash_deck", id: deckId });
  const local = projectPendingReplica(seeded, {
    pending: [
      {
        id: trash.operationId,
        edit: trash,
        requires: [],
        releasesDependents: true,
        authoredAt: NOW,
      },
    ],
    verified: [],
  });
  expect(local.skipped.size).toBe(0);
  const result = applyUserOfflineChange(db, "learner", trash, NOW);
  if (!result.ok) throw new Error(result.error);
  const shape = (rows: CollectionSnapshot["decks"]) =>
    rows.map(({ id, trashedAt, updatedAt }) => ({ id, trashedAt, updatedAt }));
  expect(shape(local.snapshot.decks)).toEqual(shape(snapshot().decks));
  expect(find(local.snapshot.decks, childId)).toMatchObject({
    trashedAt: child.trashedAt,
    updatedAt: child.updatedAt,
  });
  expect(find(local.snapshot.decks, deckId)?.trashedAt).toBe(NOW);
});

test("a Note moved to Trash offline lists with its Cards and restores like the Instance", async () => {
  const { db, noteId, cardId, snapshot } = await setup();
  const seeded = snapshot();
  const { collectionId, revision: baseRevision, syncEpoch } = seeded.cursor;
  if (!syncEpoch) throw new Error("No sync epoch");
  const trash: PendingNoteChange = {
    version: 2,
    operationId: "note-trash-op",
    collectionId,
    baseRevision,
    syncEpoch,
    command: {
      type: "note.offline_change",
      payload: { id: noteId, change: { kind: "trash" }, dependsOn: [], resolution: false },
    },
  };
  const authoredAt = Date.now();
  const ledger: OfflineSyncLedger = {
    pending: [
      { id: trash.operationId, edit: trash, requires: [], releasesDependents: true, authoredAt },
    ],
    verified: [],
  };
  const local = projectPendingReplica(seeded, ledger).snapshot;
  expect(applyUserOfflineChange(db, "learner", trash).ok).toBe(true);
  expect(trashShape(local)).toEqual(trashShape(snapshot()));
  expect(buildOfflineTrash(local, authoredAt).items).toMatchObject([
    { kind: "note", id: noteId, cardCount: 1, trashedAt: authoredAt, daysUntilPurge: 30 },
  ]);

  const restore = offlineTrash(seeded.cursor, {
    kind: "restore_note",
    id: noteId,
    targetDeckId: null,
  });
  const restored = projectPendingReplica(seeded, {
    ...ledger,
    pending: [
      ...ledger.pending,
      {
        id: restore.operationId,
        edit: restore,
        requires: [trash.operationId],
        releasesDependents: true,
      },
    ],
  }).snapshot;
  expect(
    applyUserOfflineChange(db, "learner", {
      ...restore,
      command: {
        ...restore.command,
        payload: { ...restore.command.payload, dependsOn: [trash.operationId] },
      },
    }).ok,
  ).toBe(true);
  expect(trashShape(restored)).toEqual(trashShape(snapshot()));
  expect(find(restored.cards, cardId)?.trashedAt).toBeNull();
});

test("the offline Trash lists the same items and Home Deck choices as the Instance", async () => {
  const { db, deckId, childId, splitNoteId, snapshot } = await hierarchySetup();
  // A split Note's Card in a trashed child Deck, an Orphaned Sibling, and a trashed parent Deck.
  data(trashCollectionDeck(db, "learner", { deckId: childId }));
  const survivor = snapshot().cards.find(
    (card) => card.noteId === splitNoteId && card.trashedAt === null,
  );
  if (!survivor) throw new Error("No surviving Sibling");
  data(trashCollectionCard(db, "learner", { cardId: survivor.id }));
  db.sqlite.run("update cards set trash_reason = 'orphan' where id = ?", [survivor.id]);
  data(trashCollectionDeck(db, "learner", { deckId }));
  const now = Date.now() + 3 * 86_400_000;
  const canonical = getCollectionTrash(db, snapshot().collection.id, { now });
  if (!canonical) throw new Error("No Trash");
  const local = buildOfflineTrash(snapshot(), now);
  expect(local.items.length).toBeGreaterThanOrEqual(4);
  expect(new Set(local.items.map(({ kind }) => kind))).toEqual(
    new Set(["deck", "note", "card", "orphaned_card"]),
  );
  expect(local).toEqual({
    retentionDays: canonical.retentionDays,
    activeDecks: canonical.activeDecks,
    items: canonical.items,
  });
});

test("the local overlay never recreates an entity that a pull removed", async () => {
  const { db, noteId, cardId, snapshot } = await setup();
  data(trashCollectionNote(db, "learner", { noteId }));
  const seeded = snapshot();
  const restore = offlineTrash(seeded.cursor, {
    kind: "restore_note",
    id: noteId,
    targetDeckId: null,
  });
  data(purgeCollectionTrashItems(db, "learner", { noteIds: [noteId] }));
  const ledger: OfflineSyncLedger = {
    pending: [{ id: restore.operationId, edit: restore, requires: [], releasesDependents: true }],
    verified: [],
  };
  expect(find(projectPendingReplica(seeded, ledger).snapshot.notes, noteId)?.trashedAt).toBeNull();
  const purged = projectPendingReplica(snapshot(), ledger);
  expect(purged.skipped.has(restore.operationId)).toBe(true);
  expect(find(purged.snapshot.notes, noteId)).toBeUndefined();
  expect(find(purged.snapshot.cards, cardId)).toBeUndefined();
});

test("a restore racing an Instance purge is kept for resolution without recreating the Note", async () => {
  const { db, deckId, noteId, cardId, snapshot } = await setup();
  data(trashCollectionNote(db, "learner", { noteId }));
  const seeded = snapshot().cursor;
  const restore = offlineTrash(seeded, { kind: "restore_note", id: noteId, targetDeckId: null });
  data(purgeCollectionTrashItems(db, "learner", { noteIds: [noteId] }));

  const result = applyUserOfflineChange(db, "learner", restore);
  expect(result).toMatchObject({
    ok: false,
    status: 409,
    code: "OFFLINE_TRASH_CONFLICT",
    error: "This Note was permanently deleted on the Instance.",
    currentRevision: seeded.revision + 1,
  });
  const after = snapshot();
  expect(find(after.notes, noteId)).toBeUndefined();
  expect(find(after.cards, cardId)).toBeUndefined();
  expect(after.cursor.revision).toBe(seeded.revision + 1);
  // The device still learns about the purge from an ordinary pull.
  const pull = data(getUserCollectionChanges(db, "learner", seeded, COLLECTION_PULL_VERSION));
  if (pull.kind !== "changes") throw new Error("Expected canonical changes");
  expect(pull.notes.deletedIds).toEqual([noteId]);
  expect(pull.cards.deletedIds).toEqual([cardId]);
  expect(find(after.decks, deckId)?.trashedAt).toBeNull();
});

test("an incompatible edit on another device rejects the whole attempted change", async () => {
  const { db, cardId, snapshot } = await setup();
  const seeded = snapshot().cursor;
  const trash = offlineTrash(seeded, { kind: "trash_card", id: cardId });
  // Another device moved the Card to Trash and restored it in the meantime.
  data(trashCollectionCard(db, "learner", { cardId }));
  data(restoreCollectionCard(db, "learner", { cardId }));
  const revision = snapshot().cursor.revision;

  expect(applyUserOfflineChange(db, "learner", trash)).toMatchObject({
    ok: false,
    code: "OFFLINE_TRASH_CONFLICT",
    error: "This Card changed on the Instance before it could be moved to Trash.",
  });
  expect(find(snapshot().cards, cardId)?.trashedAt).toBeNull();
  expect(snapshot().cursor.revision).toBe(revision);
});

test("a restore into a chosen Home Deck rolls back when that Deck was deleted on the Instance", async () => {
  const { db, defaultDeckId, deckId, noteId, cardId, snapshot } = await setup();
  data(trashCollectionDeck(db, "learner", { deckId }));
  const { deckId: chosen } = data(createCollectionDeck(db, "learner", { name: "Chosen" }));
  const seeded = snapshot().cursor;
  const intoChosen = offlineTrash(seeded, {
    kind: "restore_note",
    id: noteId,
    targetDeckId: chosen,
  });
  const intoDefault = offlineTrash(seeded, {
    kind: "restore_note",
    id: noteId,
    targetDeckId: defaultDeckId,
  });
  data(trashCollectionDeck(db, "learner", { deckId: chosen }));
  const revision = snapshot().cursor.revision;

  expect(applyUserOfflineChange(db, "learner", intoChosen)).toMatchObject({
    ok: false,
    code: "OFFLINE_TRASH_CONFLICT",
  });
  expect(snapshot().cursor.revision).toBe(revision);
  expect(find(snapshot().notes, noteId)?.trashedAt).not.toBeNull();

  expect(applyUserOfflineChange(db, "learner", intoDefault).ok).toBe(true);
  const restored = snapshot();
  expect(find(restored.notes, noteId)?.trashedAt).toBeNull();
  expect(find(restored.cards, cardId)).toMatchObject({ trashedAt: null, deckId: defaultDeckId });
  expect(find(restored.decks, deckId)?.trashedAt).not.toBeNull();
});

test("recovery verifies an accepted offline delete and replays an unsent restore only with complete history", async () => {
  const { db, deckId, cardId, snapshot } = await setup();
  const seeded = snapshot().cursor;
  const trash = offlineTrash(seeded, { kind: "trash_card", id: cardId });
  const restore = offlineTrash(seeded, { kind: "restore_card", id: cardId, targetDeckId: null }, [
    trash.operationId,
  ]);
  expect(applyUserOfflineChange(db, "learner", trash).ok).toBe(true);
  const recovery = data(
    reseedUserCollection(db, "learner", origin, {
      collectionId: seeded.collectionId,
      syncEpoch: seeded.syncEpoch,
      pending: [trash, restore],
    }),
  );
  expect(recovery.verified.map(({ operationId }) => operationId)).toEqual([trash.operationId]);
  expect(recovery.replayable).toEqual([restore.operationId]);
  expect(find(recovery.snapshot.cards, cardId)).toMatchObject({ trashReason: "manual", deckId });
});

test("after a Deck purge forces a refresh, a pending Deck restore needs resolution instead of a retry", async () => {
  const { db, deckId, snapshot } = await setup();
  data(trashCollectionDeck(db, "learner", { deckId }));
  const seeded = snapshot().cursor;
  const restore = offlineTrash(seeded, { kind: "restore_deck", id: deckId });
  data(purgeCollectionTrashItems(db, "learner", { deckIds: [deckId] }));
  expect(data(getUserCollectionChanges(db, "learner", seeded, COLLECTION_PULL_VERSION))).toEqual({
    kind: "reseed-required",
  });
  const recovery = data(
    reseedUserCollection(db, "learner", origin, {
      collectionId: seeded.collectionId,
      syncEpoch: seeded.syncEpoch,
      pending: [restore],
    }),
  );
  const ledger = revalidateReseed(
    {
      pending: [{ id: restore.operationId, edit: restore, requires: [], releasesDependents: true }],
      verified: [],
    },
    recovery,
    new Set([restore.operationId]),
  );
  expect(ledger.pending[0]?.problem).toEqual({
    kind: "conflict",
    revision: recovery.snapshot.cursor.revision,
    message: "This Deck was permanently deleted on the Instance.",
  });
  expect(
    projectPendingReplica(recovery.snapshot, ledger).snapshot.decks.some(({ id }) => id === deckId),
  ).toBe(false);
});
