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
import { applyOfflineTrashChange } from "../offline/offline-trash";
import { projectPendingReplica } from "../offline/pending-overlay";
import { planNoteChange, planTrashChanges } from "../offline/pending-plans";
import { stagePendingChanges } from "../offline/pending-queue";
import { type OfflineSyncLedger, revalidateReseed } from "../offline/sync-ledger";
import { buildOfflineTrash } from "../offline/trash-view";
import { createCollectionDeck, createCollectionNote } from "./collection-service";
import { getUserCollectionSnapshot, reseedUserCollection } from "./collection-snapshot-service";
import { applyUserOfflineChange, getUserCollectionChanges } from "./collection-sync-service";
import { collectionOf, createTempDirTracker } from "./test-helpers";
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
  const initial = data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin));
  const basic = initial.noteTypes.find(({ builtInKind }) => builtInKind === "basic");
  if (!basic) throw new Error("No Basic Note Type");
  const { deckId } = data(createCollectionDeck(collectionOf(db, "learner"), { name: "Biology" }));
  const { noteId } = data(
    await createCollectionNote(collectionOf(db, "learner"), {
      deckId,
      noteTypeId: basic.id,
      fields: { Front: "Cell", Back: "Unit of life" },
      tags: ["zoology", "Anatomy"],
    }),
  );
  const snapshot = () => data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin));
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

  const trashed = applyUserOfflineChange(collectionOf(db, "learner"), trash);
  expect(trashed.ok).toBe(true);
  expect(trashedState(snapshot(), { deckId, noteId, cardId })).toEqual({
    deck: true,
    note: true,
    card: "deck",
  });
  const pull = data(
    getUserCollectionChanges(collectionOf(db, "learner"), seeded, COLLECTION_PULL_VERSION),
  );
  if (pull.kind !== "changes") throw new Error("Expected canonical changes");
  expect(pull.decks.upserts.map(({ id }) => id)).toEqual([deckId]);
  expect(pull.cards.upserts.map(({ id }) => id)).toEqual([cardId]);
  expect(pull.notes.upserts.map(({ id }) => id)).toEqual([noteId]);

  expect(applyUserOfflineChange(collectionOf(db, "learner"), restore).ok).toBe(true);
  expect(trashedState(snapshot(), { deckId, noteId, cardId })).toEqual({
    deck: false,
    note: false,
    card: null,
  });
  const revision = snapshot().cursor.revision;
  const retried = applyUserOfflineChange(collectionOf(db, "learner"), trash);
  expect(retried.ok && retried.receipt?.replayed).toBe(true);
  expect(snapshot().cursor.revision).toBe(revision);
});

async function hierarchySetup() {
  const base = await setup();
  const { db, defaultDeckId, deckId, snapshot } = base;
  const { deckId: childId } = data(
    createCollectionDeck(collectionOf(db, "learner"), { name: "Cells", parentDeckId: deckId }),
  );
  const reversed = snapshot().noteTypes.find(({ builtInKind }) => builtInKind === "basic_reversed");
  if (!reversed) throw new Error("No reversed Note Type");
  const { noteId: splitNoteId } = data(
    await createCollectionNote(collectionOf(db, "learner"), {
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

type TrashParityChange = PendingTrashChange | PendingNoteChange;

/** A V6 Trash change, or moving a Note to Trash, which stays a V2 Note change on the wire. */
type PendingTrash = OfflineTrashChange | { readonly kind: "v2_note_trash"; readonly id: string };

/** Saves each change on the device through its planner, as the Trash screen and Note editor do. */
function planLocally(seeded: CollectionSnapshot, changes: readonly PendingTrash[], now: number) {
  let sync: OfflineSyncLedger = { pending: [], verified: [] };
  for (const change of changes) {
    const planner =
      change.kind === "v2_note_trash"
        ? planNoteChange(change.id, { kind: "trash" })
        : planTrashChanges([change]);
    const view = {
      generation: "generation",
      replicaId: "replica",
      grant: "grant",
      writesAllowed: true,
      snapshot: seeded,
      sync,
    };
    const staged = stagePendingChanges(view, { generation: view.generation }, planner, now);
    if (staged.status !== "saved" || !staged.ledger)
      throw new Error(`Could not save ${change.kind} offline: ${staged.status}`);
    sync = staged.ledger;
  }
  return sync;
}

function withDependsOn(edit: TrashParityChange, dependsOn: readonly string[]): TrashParityChange {
  const command = { ...edit.command, payload: { ...edit.command.payload, dependsOn } };
  return { ...edit, command } as TrashParityChange;
}

/** Every column a Trash change may write, compared exactly. */
function trashRows(snapshot: CollectionSnapshot) {
  return {
    decks: snapshot.decks.map(({ id, trashedAt, parentDeckId, updatedAt }) => ({
      id,
      trashedAt,
      parentDeckId,
      updatedAt,
    })),
    notes: snapshot.notes.map(({ id, trashedAt, updatedAt }) => ({ id, trashedAt, updatedAt })),
    cards: snapshot.cards.map(({ id, trashedAt, trashReason, deckId, updatedAt }) => ({
      id,
      trashedAt,
      trashReason,
      deckId,
      updatedAt,
    })),
  };
}

type HierarchyEnv = Awaited<ReturnType<typeof hierarchySetup>>;

const parityCases: readonly {
  readonly name: string;
  readonly arrange?: (env: HierarchyEnv) => Promise<void> | void;
  readonly pending: (env: HierarchyEnv) => readonly PendingTrash[];
}[] = [
  {
    name: "delete a Deck subtree, keeping Notes with surviving Siblings",
    pending: ({ deckId }) => [{ kind: "trash_deck", id: deckId }],
  },
  {
    name: "delete a parent Deck whose child is already in Trash",
    arrange: ({ db, childId }) =>
      void data(trashCollectionDeck(collectionOf(db, "learner"), { deckId: childId })),
    pending: ({ deckId }) => [{ kind: "trash_deck", id: deckId }],
  },
  {
    name: "restore a child Deck to the root while its parent stays in Trash",
    arrange: ({ db, deckId }) =>
      void data(trashCollectionDeck(collectionOf(db, "learner"), { deckId })),
    pending: ({ childId }) => [{ kind: "restore_deck", id: childId }],
  },
  {
    name: "restore a Deck, leaving manual and Note Trash in Trash",
    arrange: async (env) => {
      const { db, deckId, childId, cardId, snapshot } = env;
      const basic = snapshot().noteTypes.find(({ builtInKind }) => builtInKind === "basic");
      if (!basic) throw new Error("No Basic Note Type");
      const { noteId } = data(
        await createCollectionNote(collectionOf(db, "learner"), {
          deckId: childId,
          noteTypeId: basic.id,
          fields: { Front: "Ribosome", Back: "Protein factory" },
          tags: [],
        }),
      );
      data(trashCollectionNote(collectionOf(db, "learner"), { noteId }));
      data(trashCollectionCard(collectionOf(db, "learner"), { cardId }));
      data(trashCollectionDeck(collectionOf(db, "learner"), { deckId }));
    },
    pending: ({ deckId }) => [{ kind: "restore_deck", id: deckId }],
  },
  {
    name: "restore a Note into a chosen Home Deck",
    arrange: ({ db, deckId }) =>
      void data(trashCollectionDeck(collectionOf(db, "learner"), { deckId })),
    pending: ({ noteId, defaultDeckId }) => [
      { kind: "restore_note", id: noteId, targetDeckId: defaultDeckId },
    ],
  },
  {
    name: "restore a Card into a chosen Home Deck while its own is in Trash",
    arrange: ({ db, deckId }) =>
      void data(trashCollectionDeck(collectionOf(db, "learner"), { deckId })),
    pending: ({ cardId, defaultDeckId }) => [
      { kind: "restore_card", id: cardId, targetDeckId: defaultDeckId },
    ],
  },
  {
    name: "delete and restore a Card, reactivating its Note",
    arrange: ({ db, deckId, noteId, cardId, defaultDeckId }) => {
      data(trashCollectionDeck(collectionOf(db, "learner"), { deckId }));
      data(
        restoreCollectionCard(collectionOf(db, "learner"), { cardId, targetDeckId: defaultDeckId }),
      );
      data(trashCollectionNote(collectionOf(db, "learner"), { noteId }));
    },
    pending: ({ cardId }) => [
      { kind: "restore_card", id: cardId, targetDeckId: null },
      { kind: "trash_card", id: cardId },
      { kind: "restore_card", id: cardId, targetDeckId: null },
    ],
  },
  {
    name: "move a Note to Trash, then restore it",
    pending: ({ splitNoteId }) => [
      { kind: "v2_note_trash", id: splitNoteId },
      { kind: "restore_note", id: splitNoteId, targetDeckId: null },
    ],
  },
  {
    name: "move a Note to Trash",
    pending: ({ splitNoteId }) => [{ kind: "v2_note_trash", id: splitNoteId }],
  },
];

test.each(parityCases)(
  "the local overlay writes the Instance's rows when you $name",
  async ({ arrange, pending: plan }) => {
    const env = await hierarchySetup();
    const { db, snapshot } = env;
    await arrange?.(env);
    const seeded = snapshot();
    const NOW = Math.max(...trashRows(seeded).decks.map(({ updatedAt }) => updatedAt)) + 60_000;
    const ledger = planLocally(seeded, plan(env), NOW);
    // In every case each change reads the rows of the changes saved before it.
    expect(ledger.pending.map(({ requires }) => requires)).toEqual(
      ledger.pending.map((_entry, index) => ledger.pending.slice(0, index).map(({ id }) => id)),
    );
    const local = projectPendingReplica(seeded, ledger);
    expect(local.skipped.size).toBe(0);
    for (const { edit, requires } of ledger.pending) {
      // A new change's dependency keys are its prerequisites' operation IDs.
      const result = applyUserOfflineChange(
        collectionOf(db, "learner"),
        withDependsOn(edit as TrashParityChange, requires),
        NOW,
      );
      if (!result.ok) throw new Error(result.error);
    }
    expect(trashRows(local.snapshot)).toEqual(trashRows(snapshot()));
    expect(trashRows(local.snapshot)).not.toEqual(trashRows(seeded));
  },
);

test("the offline Trash lists the same items and Home Deck choices as the Instance", async () => {
  const { db, deckId, childId, splitNoteId, snapshot } = await hierarchySetup();
  // A split Note's Card in a trashed child Deck, an Orphaned Sibling, and a trashed parent Deck.
  data(trashCollectionDeck(collectionOf(db, "learner"), { deckId: childId }));
  const survivor = snapshot().cards.find(
    (card) => card.noteId === splitNoteId && card.trashedAt === null,
  );
  if (!survivor) throw new Error("No surviving Sibling");
  data(trashCollectionCard(collectionOf(db, "learner"), { cardId: survivor.id }));
  db.sqlite.run("update cards set trash_reason = 'orphan' where id = ?", [survivor.id]);
  data(trashCollectionDeck(collectionOf(db, "learner"), { deckId }));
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
  data(trashCollectionNote(collectionOf(db, "learner"), { noteId }));
  const seeded = snapshot();
  const restore = offlineTrash(seeded.cursor, {
    kind: "restore_note",
    id: noteId,
    targetDeckId: null,
  });
  data(purgeCollectionTrashItems(collectionOf(db, "learner"), { noteIds: [noteId] }));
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
  data(trashCollectionNote(collectionOf(db, "learner"), { noteId }));
  const seeded = snapshot().cursor;
  const restore = offlineTrash(seeded, { kind: "restore_note", id: noteId, targetDeckId: null });
  data(purgeCollectionTrashItems(collectionOf(db, "learner"), { noteIds: [noteId] }));

  const result = applyUserOfflineChange(collectionOf(db, "learner"), restore);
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
  const pull = data(
    getUserCollectionChanges(collectionOf(db, "learner"), seeded, COLLECTION_PULL_VERSION),
  );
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
  data(trashCollectionCard(collectionOf(db, "learner"), { cardId }));
  data(restoreCollectionCard(collectionOf(db, "learner"), { cardId }));
  const revision = snapshot().cursor.revision;

  expect(applyUserOfflineChange(collectionOf(db, "learner"), trash)).toMatchObject({
    ok: false,
    code: "OFFLINE_TRASH_CONFLICT",
    error: "This Card changed on the Instance before it could be moved to Trash.",
  });
  expect(find(snapshot().cards, cardId)?.trashedAt).toBeNull();
  expect(snapshot().cursor.revision).toBe(revision);
});

test("a restore into a chosen Home Deck rolls back when that Deck was deleted on the Instance", async () => {
  const { db, defaultDeckId, deckId, noteId, cardId, snapshot } = await setup();
  data(trashCollectionDeck(collectionOf(db, "learner"), { deckId }));
  const { deckId: chosen } = data(
    createCollectionDeck(collectionOf(db, "learner"), { name: "Chosen" }),
  );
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
  data(trashCollectionDeck(collectionOf(db, "learner"), { deckId: chosen }));
  const revision = snapshot().cursor.revision;

  expect(applyUserOfflineChange(collectionOf(db, "learner"), intoChosen)).toMatchObject({
    ok: false,
    code: "OFFLINE_TRASH_CONFLICT",
  });
  expect(snapshot().cursor.revision).toBe(revision);
  expect(find(snapshot().notes, noteId)?.trashedAt).not.toBeNull();

  expect(applyUserOfflineChange(collectionOf(db, "learner"), intoDefault).ok).toBe(true);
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
  expect(applyUserOfflineChange(collectionOf(db, "learner"), trash).ok).toBe(true);
  const recovery = data(
    reseedUserCollection(collectionOf(db, "learner"), origin, {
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
  data(trashCollectionDeck(collectionOf(db, "learner"), { deckId }));
  const seeded = snapshot().cursor;
  const restore = offlineTrash(seeded, { kind: "restore_deck", id: deckId });
  data(purgeCollectionTrashItems(collectionOf(db, "learner"), { deckIds: [deckId] }));
  expect(
    data(getUserCollectionChanges(collectionOf(db, "learner"), seeded, COLLECTION_PULL_VERSION)),
  ).toEqual({
    kind: "reseed-required",
  });
  const recovery = data(
    reseedUserCollection(collectionOf(db, "learner"), origin, {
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

test("moving a Note already in Trash to Trash again writes nothing on either side", async () => {
  const { db, noteId, cardId, snapshot } = await setup();
  data(trashCollectionNote(collectionOf(db, "learner"), { noteId }));
  const seeded = snapshot();
  const NOW = Math.max(...trashRows(seeded).notes.map(({ updatedAt }) => updatedAt)) + 60_000;

  // ADR-0005: it keeps its own Trash time, and so does the offline overlay's copy of it.
  const rows = {
    decks: new Map(seeded.decks.map((row) => [row.id, row])),
    notes: new Map(seeded.notes.map((row) => [row.id, row])),
    cards: new Map(seeded.cards.map((row) => [row.id, row])),
  };
  expect(applyOfflineTrashChange(rows, { kind: "trash_note", id: noteId }, NOW)).toEqual({
    deckIds: [],
    noteIds: [],
    cardIds: [],
  });

  const result = executeCollectionCommand(
    db,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: "trash-again",
      collectionId: seeded.collection.id,
      command: { type: "note.trash", payload: { id: noteId } },
    },
    { now: NOW },
  );
  if (!result.ok) throw new Error(result.message);

  const after = snapshot();
  expect(trashRows(after)).toEqual(trashRows(seeded));
  expect(find(after.notes, noteId)?.trashedAt).toBe(find(seeded.notes, noteId)?.trashedAt);
  expect(find(after.cards, cardId)?.trashedAt).toBe(find(seeded.cards, cardId)?.trashedAt);
  expect(
    trashRows({
      ...seeded,
      decks: [...rows.decks.values()],
      notes: [...rows.notes.values()],
      cards: [...rows.cards.values()],
    }),
  ).toEqual(trashRows(after));
  // No row changed, so a device pulling since before the command has nothing to learn.
  const pull = data(
    getUserCollectionChanges(collectionOf(db, "learner"), seeded.cursor, COLLECTION_PULL_VERSION),
  );
  if (pull.kind !== "changes") throw new Error("Expected canonical changes");
  expect(pull.notes.upserts).toEqual([]);
  expect(pull.cards.upserts).toEqual([]);
});
