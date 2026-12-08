import { afterEach, expect, test } from "bun:test";
import {
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  migrateDatabase,
  openDatabase,
  queryTodaySummary,
  resolveStatsScope,
  user,
} from "@openstudy/db";
import {
  type CollectionSnapshot,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  OFFLINE_STUDY_SETTINGS_VERSION,
  type PendingRating,
  type PendingReviewUndo,
} from "@openstudy/domain";
import {
  buildScheduleContextForCard,
  getStudyDay,
  offlineCardPrecondition,
  offlineStudyRules,
  planOfflineRating,
} from "@openstudy/scheduler";
import { applyCollectionPull } from "../offline/replica-pull";
import {
  type OfflinePendingChange,
  type OfflineSyncLedger,
  recordVerified,
  revalidateReseed,
} from "../offline/sync-ledger";
import { readOfflineTodaySummary } from "../offline/today-summary";
import { createCollectionNote } from "./collection-service";
import { getUserCollectionSnapshot, reseedUserCollection } from "./collection-snapshot-service";
import { applyUserOfflineChange, getUserCollectionChanges } from "./collection-sync-service";
import { collectionOf, createTempDirTracker } from "./test-helpers";

// A device's Today Summary (replica baseline + its ledger) must equal the Instance's M6 Today
// Summary for the same Reviews at every step: queued, uploaded with a lost response, recovered
// by receipt, acknowledged by a pull, and undone.

const origin = "https://openstudy.test";
const dirs = createTempDirTracker("openstudy-offline-today-");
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
  const now = new Date();
  db.db
    .insert(user)
    .values({
      id: "learner",
      name: "Learner",
      email: "l@example.test",
      createdAt: now,
      updatedAt: now,
    })
    .run();
  const { defaultDeckId } = ensureUserCollectionSeeded(db, "learner", {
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
  const card = snapshot.cards.find((row) => row.noteId === noteId);
  if (!card) throw new Error("No Card");
  const collectionId = snapshot.collection.id;
  function online(deckId?: string) {
    const scope = deckId ? ({ kind: "deck", deckId } as const) : ({ kind: "collection" } as const);
    const resolved = resolveStatsScope(db, collectionId, scope);
    if (resolved.status !== "ready") throw new Error(resolved.status);
    return queryTodaySummary(db, resolved);
  }
  return { db, snapshot, card, noteId, deckId: defaultDeckId, online };
}

/** The same rating `saveOfflineRating` queues: its upload plus the device's scheduling result. */
function queueRating(
  snapshot: CollectionSnapshot,
  cardId: string,
  noteId: string,
  reviewedAt: number,
) {
  const card = snapshot.cards.find(({ id }) => id === cardId);
  const { collectionId, revision: baseRevision, syncEpoch } = snapshot.cursor;
  if (!card || !syncEpoch) throw new Error("Offline Card checkpoint missing");
  const studyDay = getStudyDay(reviewedAt, snapshot.collection);
  const source = { ...snapshot, presets: snapshot.deckPresets, studyDay };
  const context = buildScheduleContextForCard(source, card, reviewedAt);
  const planned = planOfflineRating({ card, rating: 3, durationMs: 900, context });
  const edit: PendingRating = {
    version: 4,
    operationId: `answer-${cardId}`,
    collectionId,
    baseRevision,
    syncEpoch,
    command: {
      type: "review.offline_rate",
      payload: {
        id: `review-${cardId}`,
        cardId,
        targetDeckId: card.deckId,
        reviewedAt,
        studyDay,
        rating: 3,
        durationMs: planned.scheduled.durationMs,
        studyEarly: false,
        before: offlineCardPrecondition(card),
        rules: offlineStudyRules(source, card, card.deckId, context),
        buriedSiblingIds: [],
        dayLoad: planned.dayLoad,
        dependsOn: [],
      },
    },
  };
  const entry: OfflinePendingChange = {
    id: edit.operationId,
    edit,
    localRating: { ...planned.scheduled, noteId },
    requires: [],
    releasesDependents: true,
  };
  return { edit, entry };
}

function queueUndo(
  rating: PendingRating,
  ratingEntryId: string,
  noteId: string,
): OfflinePendingChange {
  const edit: PendingReviewUndo = {
    version: 5,
    operationId: `undo-${rating.operationId}`,
    collectionId: rating.collectionId,
    baseRevision: rating.baseRevision,
    syncEpoch: rating.syncEpoch,
    command: {
      type: "review.offline_undo",
      payload: { reviewId: rating.command.payload.id, ratingOperationId: rating.operationId },
    },
  };
  return {
    id: edit.operationId,
    edit,
    requires: [ratingEntryId],
    releasesDependents: true,
    localUndo: { noteId, cardIds: [rating.command.payload.cardId], addedLeechTag: false },
  };
}

function deviceToday(
  device: { snapshot: CollectionSnapshot; sync: OfflineSyncLedger },
  deckId?: string,
) {
  const summary = readOfflineTodaySummary(device, deckId ?? null, Date.now());
  if (summary.status !== "ready") throw new Error(summary.status);
  return summary.today;
}

const empty: OfflineSyncLedger = { pending: [], verified: [] };
const zero = { learn: 0, review: 0, relearn: 0, cram: 0 };
const oneNewCard = {
  totalCount: 1,
  countsByKind: { ...zero, learn: 1 },
  durationMs: 900,
  averageDurationMs: 900,
  againCount: 0,
  scheduledCount: 1,
  scheduledPassCount: 1,
  newCardsCount: 1,
};

test("a queued Review counts once through a lost response, receipt recovery, and its pull", async () => {
  const { db, snapshot, card, noteId, deckId, online } = await setup();
  const { edit, entry } = queueRating(snapshot, card.id, noteId, Date.now());
  const queued = { snapshot, sync: { ...empty, pending: [entry] } };
  expect(deviceToday(queued)).toEqual(oneNewCard);
  expect(deviceToday(queued, deckId)).toEqual(oneNewCard);

  // The upload commits on the Instance, but the device never sees the response.
  expect(applyUserOfflineChange(collectionOf(db, "learner"), edit, Date.now())).toMatchObject({
    ok: true,
  });
  expect(online()).toEqual(oneNewCard);
  expect(deviceToday(queued)).toEqual(online());

  // Even a pull published before its receipt cannot count the Review twice.
  const pull = data(getUserCollectionChanges(collectionOf(db, "learner"), snapshot.cursor, 2));
  if (pull.kind !== "changes") throw new Error("Expected changes");
  const pulled = { snapshot: applyCollectionPull(snapshot, pull), sync: queued.sync };
  expect(deviceToday(pulled)).toEqual(online());

  // Receipt recovery publishes the new baseline and marks the rating verified together.
  const recovery = data(
    reseedUserCollection(collectionOf(db, "learner"), origin, {
      ...snapshot.cursor,
      pending: [edit],
    }),
  );
  const recovered = {
    snapshot: recovery.snapshot,
    sync: revalidateReseed(queued.sync, recovery, new Set([edit.operationId])),
  };
  expect(recovered.sync.pending).toEqual([]);
  expect(deviceToday(recovered)).toEqual(online());
  expect(deviceToday(recovered, deckId)).toEqual(online(deckId));

  // The ordinary path: a replayed receipt and its pull commit together.
  const replay = applyUserOfflineChange(collectionOf(db, "learner"), edit, Date.now());
  if (!replay.ok) throw new Error(replay.error);
  expect(replay.receipt.replayed).toBe(true);
  const acknowledged = {
    snapshot: applyCollectionPull(snapshot, pull),
    sync: recordVerified(queued.sync, replay.receipt),
  };
  expect(deviceToday(acknowledged)).toEqual(online());
});

test("Undo removes a queued Review and subtracts a verified one until the Undo syncs", async () => {
  const { db, snapshot, card, noteId, deckId, online } = await setup();
  const { edit, entry } = queueRating(snapshot, card.id, noteId, Date.now());
  const undo = queueUndo(edit, entry.id, noteId);
  const none = { ...oneNewCard, totalCount: 0, countsByKind: zero, durationMs: 0 };
  const emptyToday = {
    ...none,
    averageDurationMs: null,
    scheduledCount: 0,
    scheduledPassCount: 0,
    newCardsCount: 0,
  };
  expect(deviceToday({ snapshot, sync: { ...empty, pending: [entry, undo] } })).toEqual(emptyToday);

  const applied = applyUserOfflineChange(collectionOf(db, "learner"), edit, Date.now());
  if (!applied.ok) throw new Error(applied.error);
  const pull = data(getUserCollectionChanges(collectionOf(db, "learner"), snapshot.cursor, 2));
  if (pull.kind !== "changes") throw new Error("Expected changes");
  const verified = {
    snapshot: applyCollectionPull(snapshot, pull),
    sync: recordVerified({ ...empty, pending: [entry] }, applied.receipt),
  };
  expect(deviceToday(verified)).toEqual(oneNewCard);

  const undone = { ...verified, sync: { ...verified.sync, pending: [undo] } };
  expect(deviceToday(undone)).toEqual(emptyToday);
  expect(deviceToday(undone, deckId)).toEqual(emptyToday);

  const undoApplied = applyUserOfflineChange(collectionOf(db, "learner"), undo.edit, Date.now());
  if (!undoApplied.ok) throw new Error(undoApplied.error);
  expect(online()).toEqual(emptyToday);
  const after = data(
    getUserCollectionChanges(collectionOf(db, "learner"), verified.snapshot.cursor, 2),
  );
  if (after.kind !== "changes") throw new Error("Expected changes");
  const synced = {
    snapshot: applyCollectionPull(verified.snapshot, after),
    sync: recordVerified(undone.sync, undoApplied.receipt),
  };
  expect(deviceToday(synced)).toEqual(online());
});

test("a conflicted rating is not counted, and a Deck drops a Card whose Note was trashed here", async () => {
  const { db, snapshot, card, noteId, deckId, online } = await setup();
  const { edit, entry } = queueRating(snapshot, card.id, noteId, Date.now());
  const conflict = { ...entry, problem: { kind: "conflict" as const, message: "Rejected" } };
  expect(deviceToday({ snapshot, sync: { ...empty, pending: [conflict] } }).totalCount).toBe(0);

  const trash: OfflinePendingChange = {
    id: "trash-note",
    requires: [],
    releasesDependents: true,
    edit: {
      version: 2,
      operationId: "trash-note",
      collectionId: snapshot.collection.id,
      baseRevision: snapshot.cursor.revision,
      syncEpoch: edit.syncEpoch,
      command: {
        type: "note.offline_change",
        payload: { id: noteId, dependsOn: [], resolution: false, change: { kind: "trash" } },
      },
    },
  };
  const device = { snapshot, sync: { ...empty, pending: [entry, trash] } };
  expect(deviceToday(device).totalCount).toBe(1);
  expect(deviceToday(device, deckId).totalCount).toBe(0);

  expect(applyUserOfflineChange(collectionOf(db, "learner"), edit, Date.now())).toMatchObject({
    ok: true,
  });
  const result = executeCollectionCommand(
    db,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: crypto.randomUUID(),
      collectionId: snapshot.collection.id,
      command: { type: "note.trash", payload: { id: noteId } },
    },
    { actorUserId: "learner" },
  );
  if (!result.ok) throw new Error(result.message);
  expect(deviceToday(device)).toEqual(online());
  expect(deviceToday(device, deckId)).toEqual(online(deckId));
});

test("an older replica without a baseline reports it instead of undercounting", async () => {
  const { snapshot } = await setup();
  const { todayStats: _baseline, ...older } = snapshot;
  const summary = readOfflineTodaySummary({ snapshot: older, sync: empty }, null, Date.now());
  expect(summary).toMatchObject({ status: "ready", baseline: "missing" });
  expect(readOfflineTodaySummary({ snapshot, sync: empty }, "missing-deck", Date.now())).toEqual({
    status: "deck_not_found",
  });
});

test("the current Study Day follows Study Day settings changed on this device", async () => {
  const { snapshot } = await setup();
  const { cursor, collection } = snapshot;
  if (!cursor.syncEpoch) throw new Error("No sync epoch");
  const before = { timezone: collection.timezone, dayRolloverHour: collection.dayRolloverHour };
  const after = { timezone: "Pacific/Kiritimati", dayRolloverHour: 4 };
  const settings: OfflinePendingChange = {
    id: "settings",
    requires: [],
    releasesDependents: true,
    edit: {
      version: OFFLINE_STUDY_SETTINGS_VERSION,
      operationId: "settings",
      collectionId: collection.id,
      baseRevision: cursor.revision,
      syncEpoch: cursor.syncEpoch,
      command: {
        type: "study_settings.offline_change",
        payload: { change: { kind: "collection_preferences", before, after }, dependsOn: [] },
      },
    },
  };
  // 20:00 UTC is already the next day, past rollover, at UTC+14.
  const now = Date.UTC(2050, 0, 2, 20);
  expect(readOfflineTodaySummary({ snapshot, sync: empty }, null, now)).toMatchObject({
    studyDay: getStudyDay(now, collection),
  });
  expect(
    readOfflineTodaySummary({ snapshot, sync: { ...empty, pending: [settings] } }, null, now),
  ).toMatchObject({ studyDay: getStudyDay(now, after) });
  expect(getStudyDay(now, after)).not.toBe(getStudyDay(now, collection));
});
