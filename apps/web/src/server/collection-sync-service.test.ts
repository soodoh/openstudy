import { afterEach, expect, test } from "bun:test";
import {
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  migrateDatabase,
  openDatabase,
  user,
} from "@openstudy/db";
import {
  type CollectionCursor,
  offlineCommandEnvelope,
  type PendingNoteAuthoring,
  type PendingNoteChange,
} from "@openstudy/domain";
import { createCollectionNote, updateCollectionNote } from "./collection-service";
import { getUserCollectionSnapshot, reseedUserCollection } from "./collection-snapshot-service";
import { applyUserOfflineNoteEdit, getUserCollectionChanges } from "./collection-sync-service";
import { createTempDirTracker } from "./test-helpers";

const origin = "https://openstudy.test";
const dirs = createTempDirTracker("openstudy-sync-");
const connections: ReturnType<typeof openDatabase>[] = [];

afterEach(() => {
  for (const connection of connections.splice(0)) connection.close();
  dirs.cleanup();
});

function open(dataDir: string) {
  const db = openDatabase({ dataDir });
  connections.push(db);
  return db;
}

function data<T>(result: { ok: true; data: T } | { ok: false; error: string }): T {
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

async function setup() {
  const dataDir = dirs.create();
  const db = open(dataDir);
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
  const { defaultDeckId } = ensureUserCollectionSeeded(db, "learner");
  const initial = data(getUserCollectionSnapshot(db, "learner", origin));
  const basic = initial.noteTypes.find(({ builtInKind }) => builtInKind === "basic");
  if (!basic) throw new Error("No Basic Note Type");
  const { noteId } = data(
    await createCollectionNote(db, "learner", {
      deckId: defaultDeckId,
      noteTypeId: basic.id,
      fields: { Front: "Question", Back: "Answer" },
      tags: [],
    }),
  );
  return {
    db,
    dataDir,
    noteId,
    cursor: data(getUserCollectionSnapshot(db, "learner", origin)).cursor,
  };
}

function pending(cursor: CollectionCursor, id: string, operationId: string): PendingNoteChange {
  if (!cursor.syncEpoch) throw new Error("No sync history");
  return {
    version: 2,
    operationId,
    collectionId: cursor.collectionId,
    syncEpoch: cursor.syncEpoch,
    baseRevision: cursor.revision,
    command: {
      type: "note.offline_change",
      payload: {
        id,
        change: { kind: "field", fieldName: "Front", before: "Question", value: operationId },
        dependsOn: [],
        resolution: false,
      },
    },
  };
}

test("a stale Card impact rolls back the entire offline Note edit", async () => {
  const { db, noteId } = await setup();
  const before = data(getUserCollectionSnapshot(db, "learner", origin));
  const { cursor } = before;
  const type = before.noteTypes.find(({ builtInKind }) => builtInKind === "basic");
  const card = before.cards.find((row) => row.noteId === noteId);
  if (!cursor.syncEpoch || !type || !card) throw new Error("Missing generation inputs");
  const edit: PendingNoteAuthoring = {
    version: 3,
    operationId: "stale-card-impact",
    collectionId: cursor.collectionId,
    syncEpoch: cursor.syncEpoch,
    baseRevision: cursor.revision,
    command: {
      type: "note.offline_author",
      payload: {
        id: noteId,
        noteTypeId: type.id,
        noteTypeName: type.name,
        noteTypeUpdatedAt: type.updatedAt,
        intent: { kind: "update", deckId: card.deckId },
        fields: { Front: "", Back: "Uncommitted answer" },
        tags: ["uncommitted::tag"],
        dependsOn: [],
        cards: [],
        transitions: [
          {
            id: "a-stale-card-id",
            generationKey: card.generationKey,
            deckId: card.deckId,
            trashed: true,
            trashReason: "orphan",
          },
        ],
      },
    },
  };
  expect(applyUserOfflineNoteEdit(db, "learner", edit)).toMatchObject({
    ok: false,
    code: "OFFLINE_NOTE_CONFLICT",
  });
  expect(data(getUserCollectionSnapshot(db, "learner", origin))).toEqual(before);
});

test("offline commands require the history marker at the Collection command boundary", async () => {
  const { db, noteId, cursor } = await setup();
  const edit = pending(cursor, noteId, "Offline edit");
  const envelope = offlineCommandEnvelope(edit);
  const executeWithoutMarker = () =>
    executeCollectionCommand(db, envelope, { actorUserId: "learner" });
  expect(executeWithoutMarker()).toMatchObject({ ok: false, code: "STALE_BASE_REVISION" });
  expect(applyUserOfflineNoteEdit(db, "learner", edit).ok).toBe(true);
  expect(executeWithoutMarker()).toMatchObject({ ok: false, code: "STALE_BASE_REVISION" });
});

test("expired cursors reseed at a fresh checkpoint, verifying retained receipts but not assuming the rest are safe", async () => {
  const { db, noteId, cursor } = await setup();
  const accepted = pending(cursor, noteId, "Accepted edit");
  const queued = pending(cursor, noteId, "Queued edit");
  const applied = applyUserOfflineNoteEdit(db, "learner", accepted);
  if (!applied.ok) throw new Error(applied.error);
  for (let number = 1; number <= 500; number++) {
    data(
      updateCollectionNote(db, "learner", {
        noteId,
        fields: { Front: "Accepted edit", Back: `Answer ${number}` },
      }),
    );
  }
  expect(data(getUserCollectionChanges(db, "learner", cursor))).toEqual({
    kind: "reseed-required",
  });
  const recover = (pending: readonly PendingNoteChange[]) =>
    data(reseedUserCollection(db, "learner", origin, { ...cursor, pending }));
  expect(recover([accepted, queued])).toMatchObject({
    sameInstanceHistory: true,
    verified: [{ ...applied.receipt, replayed: true }],
    replayable: [],
    snapshot: {
      cursor: { ...cursor, revision: cursor.revision + 501 },
      notes: [
        expect.objectContaining({
          id: noteId,
          fields: { Front: "Accepted edit", Back: "Answer 500" },
        }),
      ],
    },
  });
  expect(recover([{ ...queued, operationId: accepted.operationId }]).verified).toEqual([]);
  // Simulate receipt compaction, leaving canonical data and the revision intact.
  db.sqlite.run("DELETE FROM command_receipts WHERE collection_id = ? AND operation_id = ?", [
    cursor.collectionId,
    accepted.operationId,
  ]);
  const compacted = recover([accepted]);
  expect(compacted).toMatchObject({
    verified: [],
    replayable: [],
    snapshot: { cursor: { revision: cursor.revision + 501 } },
  });
});

test("an Instance restart preserves history, but a restored history rejects the same numeric revision and its old receipts", async () => {
  const { db, dataDir, noteId } = await setup();
  db.sqlite.run("UPDATE instance_sync_history SET marker = 'backup:old' WHERE id = 1");
  const cursor = data(getUserCollectionSnapshot(db, "learner", origin)).cursor;
  const accepted = pending(cursor, noteId, "Before restore");
  expect(applyUserOfflineNoteEdit(db, "learner", accepted).ok).toBe(true);
  const before = data(getUserCollectionSnapshot(db, "learner", origin)).cursor;
  db.close();
  const reopened = open(dataDir);
  migrateDatabase(reopened);
  expect(data(getUserCollectionChanges(reopened, "learner", before))).toMatchObject({
    kind: "changes",
    cursor: before,
  });
  // The future restore-prep command must set a distinct marker even if receipts survived.
  reopened.sqlite.run("UPDATE instance_sync_history SET marker = 'backup' WHERE id = 1");
  const queued = pending(before, noteId, "Queued in the old history");
  expect(data(getUserCollectionChanges(reopened, "learner", before))).toEqual({
    kind: "reseed-required",
  });
  for (const edit of [accepted, queued]) {
    expect(applyUserOfflineNoteEdit(reopened, "learner", edit)).toMatchObject({
      ok: false,
      status: 409,
    });
  }
  const recovered = data(
    reseedUserCollection(reopened, "learner", origin, { ...before, pending: [accepted, queued] }),
  );
  expect(recovered).toMatchObject({
    sameInstanceHistory: false,
    verified: [],
    replayable: [],
    snapshot: { cursor: { revision: before.revision } },
  });
  expect(recovered.snapshot.cursor.syncEpoch).not.toBe(before.syncEpoch);
});
