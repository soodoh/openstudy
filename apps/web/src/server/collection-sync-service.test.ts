import { afterEach, expect, test } from "bun:test";
import { cpSync } from "node:fs";
import {
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  loadCardReviewHistory,
  migrateDatabase,
  openDatabase,
  rotateInstanceSyncHistory,
  user,
} from "@openstudy/db";
import {
  type CollectionCursor,
  type CollectionSnapshot,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  type DomainCommand,
  MAX_PENDING_CHANGES,
  offlineCommandEnvelope,
  type PendingNoteAuthoring,
  type PendingNoteChange,
  type PendingRating,
} from "@openstudy/domain";
import {
  addStudyDays,
  buildScheduleContextForCard,
  buryCard,
  diffStudyDays,
  getStudyDay,
  getStudyDayStartAt,
  offlineCardPrecondition,
  offlineStudyRules,
  planOfflineRating,
  scheduleReview,
} from "@openstudy/scheduler";
import { createCollectionNote, updateCollectionNote } from "./collection-service";
import { getUserCollectionSnapshot, reseedUserCollection } from "./collection-snapshot-service";
import { applyUserOfflineChange, getUserCollectionChanges } from "./collection-sync-service";
import pendingRatingV4Legacy from "./fixtures/pending-rating-v4-legacy.json";
import { rateStudyCard, revealStudyCard } from "./study-service";
import { collectionOf, createTempDirTracker } from "./test-helpers";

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
  return {
    db,
    dataDir,
    noteId,
    defaultDeckId,
    defaultPresetId,
    cursor: data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin)).cursor,
  };
}

const answerTime = Date.UTC(2050, 0, 2, 3, 50);
const answerDay = "2050-01-01";
const afterRollover = Date.UTC(2050, 0, 2, 4, 1);

function offlineRating(
  snapshot: CollectionSnapshot,
  cardId: string,
  rating: 1 | 4 = 1,
  reviewedAt = answerTime,
): PendingRating {
  const card = snapshot.cards.find(({ id }) => id === cardId);
  const { collectionId, revision: baseRevision, syncEpoch } = snapshot.cursor;
  if (!card || !syncEpoch) throw new Error("Offline Card checkpoint missing");
  const studyDay = getStudyDay(reviewedAt, snapshot.collection);
  const source = { ...snapshot, presets: snapshot.deckPresets, studyDay };
  const context = buildScheduleContextForCard(source, card, reviewedAt);
  return {
    version: 4,
    operationId: `answer-${cardId}-${reviewedAt}`,
    collectionId,
    baseRevision,
    syncEpoch,
    command: {
      type: "review.offline_rate",
      payload: {
        id: `review-${cardId}-${reviewedAt}`,
        cardId,
        targetDeckId: card.deckId,
        reviewedAt,
        studyDay,
        rating,
        durationMs: 900,
        studyEarly: false,
        before: offlineCardPrecondition(card),
        rules: offlineStudyRules(source, card, card.deckId, context),
        buriedSiblingIds: [],
        dayLoad: planOfflineRating({ card, rating, durationMs: 900, context }).dayLoad,
        dependsOn: [],
      },
    },
  };
}

function writeCommand(
  db: Awaited<ReturnType<typeof setup>>["db"],
  collectionId: string,
  command: DomainCommand,
) {
  const result = executeCollectionCommand(
    db,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      collectionId,
      operationId: crypto.randomUUID(),
      command,
    },
    { actorUserId: "learner", now: answerTime - 1_000 },
  );
  if (!result.ok) throw new Error(result.message);
}

test("replays a pre-rollover answer exactly once on its original Study Day", async () => {
  const { db, noteId } = await setup();
  const before = data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin));
  const card = before.cards.find((card) => card.noteId === noteId);
  if (!card) throw new Error("No Card");
  const edit = offlineRating(before, card.id);
  const first = applyUserOfflineChange(collectionOf(db, "learner"), edit, afterRollover);
  const retry = applyUserOfflineChange(
    collectionOf(db, "learner"),
    edit,
    afterRollover + 86_400_000,
  );
  expect(first).toMatchObject({
    ok: true,
    receipt: { replayed: false, reviewDue: { dueAt: answerTime + 60_000, dueDay: null } },
  });
  if (!first.ok) throw new Error(first.error);
  expect(retry).toMatchObject({ ok: true, receipt: { ...first.receipt, replayed: true } });
  expect(loadCardReviewHistory(db, before.collection.id, card.id)).toMatchObject([
    { id: edit.command.payload.id, reviewedAt: answerTime, studyDay: "2050-01-01", rating: 1 },
  ]);
  expect(data(getUserCollectionChanges(collectionOf(db, "learner"), before.cursor))).toMatchObject({
    kind: "changes",
    cards: {
      upserts: [
        { id: card.id, scheduling: { state: "learning", reps: 1, dueAt: answerTime + 60_000 } },
      ],
    },
  });
});

function offlineUndo(rating: PendingRating, baseRevision = rating.baseRevision) {
  return {
    version: 5,
    operationId: `undo-${rating.operationId}`,
    collectionId: rating.collectionId,
    baseRevision,
    syncEpoch: rating.syncEpoch,
    command: {
      type: "review.offline_undo",
      payload: { reviewId: rating.command.payload.id, ratingOperationId: rating.operationId },
    },
  } as const;
}

test("orders a queued Undo after its exact Review and retries both without duplicating it", async () => {
  const { db, noteId } = await setup();
  const before = data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin));
  const card = before.cards.find((row) => row.noteId === noteId);
  if (!card) throw new Error("No Card");
  const rating = offlineRating(before, card.id);
  const undo = offlineUndo(rating);
  expect(applyUserOfflineChange(collectionOf(db, "learner"), undo, afterRollover)).toMatchObject({
    ok: false,
    code: "OFFLINE_DEPENDENCY_UNVERIFIED",
  });
  expect(applyUserOfflineChange(collectionOf(db, "learner"), rating, afterRollover)).toMatchObject({
    ok: true,
    receipt: { replayed: false },
  });
  expect(applyUserOfflineChange(collectionOf(db, "learner"), rating, afterRollover)).toMatchObject({
    ok: true,
    receipt: { replayed: true },
  });
  expect(
    applyUserOfflineChange(collectionOf(db, "learner"), undo, afterRollover + 1),
  ).toMatchObject({
    ok: true,
    receipt: { replayed: false },
  });
  expect(
    applyUserOfflineChange(collectionOf(db, "learner"), undo, afterRollover + 2),
  ).toMatchObject({
    ok: true,
    receipt: { replayed: true },
  });
  expect(loadCardReviewHistory(db, before.collection.id, card.id)).toMatchObject([
    { id: rating.command.payload.id, undoneAt: afterRollover + 1 },
  ]);
  expect(data(getUserCollectionChanges(collectionOf(db, "learner"), before.cursor))).toMatchObject({
    kind: "changes",
    cards: { upserts: [{ id: card.id, scheduling: card.scheduling }] },
  });
});

/** Offline rating of the seeded Card, accepted by the Instance; its Undo is still on the device. */
async function acceptedRating() {
  const state = await setup();
  const { db, noteId } = state;
  // An online rating of another Note's Card, so there is an unrelated Review to undo.
  const { noteTypes } = data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin));
  const basic = noteTypes.find(({ builtInKind }) => builtInKind === "basic");
  if (!basic) throw new Error("No Basic Note Type");
  const other = data(
    await createCollectionNote(collectionOf(db, "learner"), {
      deckId: state.defaultDeckId,
      noteTypeId: basic.id,
      fields: { Front: "Other", Back: "Answer" },
      tags: [],
    }),
  );
  const cardOf = (noteId: string) => {
    const { cards } = data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin));
    const card = cards.find((row) => row.noteId === noteId);
    if (!card) throw new Error("No Card");
    return card;
  };
  const unrelated = data(
    await rateStudyCard(collectionOf(db, "learner"), {
      deckId: state.defaultDeckId,
      cardId: cardOf(other.noteId).id,
      rating: 3,
      durationMs: 900,
    }),
  );
  const before = data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin));
  const card = cardOf(noteId);
  const rating = offlineRating(before, card.id);
  expect(applyUserOfflineChange(collectionOf(db, "learner"), rating, afterRollover)).toMatchObject({
    ok: true,
  });
  return {
    ...state,
    collectionId: before.collection.id,
    cardId: card.id,
    rating,
    unrelatedReviewId: unrelated.reviewId,
  };
}

type AcceptedRating = Awaited<ReturnType<typeof acceptedRating>>;

const onlineBetween: readonly {
  readonly name: string;
  readonly command: (state: AcceptedRating) => DomainCommand;
}[] = [
  {
    name: "an online Attempt",
    command: ({ cardId }) => ({
      type: "attempt.create",
      payload: {
        id: "attempt-between",
        cardId,
        seed: "seed",
        submittedAnswer: "Answer",
        gradingResult: { passed: true, expected: "Answer", submitted: "Answer" },
      },
    }),
  },
  {
    name: "an online Undo of an unrelated Card's Review",
    command: ({ unrelatedReviewId }) => ({
      type: "review.undo",
      payload: { reviewId: unrelatedReviewId },
    }),
  },
];

for (const { name, command } of onlineBetween) {
  test(`an offline Undo still applies after ${name}`, async () => {
    const state = await acceptedRating();
    const { db, collectionId, rating } = state;
    writeCommand(db, collectionId, command(state));
    expect(
      applyUserOfflineChange(collectionOf(db, "learner"), offlineUndo(rating), afterRollover),
    ).toMatchObject({ ok: true });
  });
}

test("an offline Undo conflicts when the same Review was already undone online", async () => {
  const { db, collectionId, cardId, rating } = await acceptedRating();
  const reviewId = rating.command.payload.id;
  writeCommand(db, collectionId, {
    type: "review.undo",
    payload: { reviewId, undoneAt: answerTime },
  });
  expect(
    applyUserOfflineChange(collectionOf(db, "learner"), offlineUndo(rating), afterRollover),
  ).toMatchObject({ ok: false, code: "OFFLINE_REVIEW_CONFLICT" });
  expect(loadCardReviewHistory(db, collectionId, cardId)).toMatchObject([
    { id: reviewId, undoneAt: answerTime },
  ]);
});

test("snapshots, pulls, and recovery carry today's Review baseline at their checkpoint, counting a replayed rating once", async () => {
  const { db, noteId } = await setup();
  const before = data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin));
  const card = before.cards.find((row) => row.noteId === noteId);
  if (!card) throw new Error("No Card");
  const reviewedAt = Date.now();
  const today = getStudyDay(reviewedAt, before.collection);
  const zero = { learn: 0, review: 0, relearn: 0, cram: 0 };
  expect(before.todayStats).toMatchObject({
    currentStudyDay: today,
    collection: { countsByKind: zero, durationMs: 0, newCardsCount: 0 },
    byHomeDeck: {},
    newCardReviewCounts: {},
  });

  // The first upload commits but its response is lost; the retry replays the same receipt.
  const rating = offlineRating(before, card.id, 4, reviewedAt);
  expect(applyUserOfflineChange(collectionOf(db, "learner"), rating, reviewedAt + 1)).toMatchObject(
    { ok: true },
  );
  expect(applyUserOfflineChange(collectionOf(db, "learner"), rating, reviewedAt + 2)).toMatchObject(
    {
      ok: true,
      receipt: { replayed: true },
    },
  );
  const counted = {
    currentStudyDay: today,
    collection: {
      countsByKind: { ...zero, learn: 1 },
      durationMs: 900,
      againCount: 0,
      scheduledCount: 1,
      scheduledPassCount: 1,
      newCardsCount: 1,
    },
    byHomeDeck: { [card.deckId]: { countsByKind: { ...zero, learn: 1 }, newCardsCount: 1 } },
    newCardReviewCounts: { [card.id]: 1 },
  };
  expect(
    data(getUserCollectionChanges(collectionOf(db, "learner"), before.cursor, 2)),
  ).toMatchObject({
    kind: "changes",
    todayStats: counted,
  });
  const recovered = data(
    reseedUserCollection(collectionOf(db, "learner"), origin, {
      ...before.cursor,
      pending: [rating],
    }),
  );
  expect(recovered.verified).toMatchObject([{ operationId: rating.operationId }]);
  expect(recovered.snapshot.todayStats).toMatchObject(counted);
  expect(
    data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin)).todayStats,
  ).toMatchObject(counted);
});

test.each([false, true])(
  "Undo a suspension and leech Tag without undoing newer Tag work (leech touched: %s)",
  async (retagged) => {
    const { db, defaultPresetId, defaultDeckId, noteId, cursor } = await setup();
    const snapshot = () => data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin));
    const initial = snapshot();
    const card = initial.cards.find((row) => row.noteId === noteId);
    const preset = initial.deckPresets.find(({ id }) => id === defaultPresetId);
    if (!card || !preset) throw new Error("Missing initial Card or preset");
    writeCommand(db, cursor.collectionId, {
      type: "deck_preset.update",
      payload: { id: preset.id, config: { ...preset.config, leechThreshold: 1 } },
    });
    expect(
      (
        await rateStudyCard(collectionOf(db, "learner"), {
          deckId: defaultDeckId,
          cardId: card.id,
          now: answerTime,
          durationMs: 100,
          rating: 4,
        })
      ).ok,
    ).toBe(true);
    const lapseTime = Date.UTC(2050, 0, 20);
    const before = snapshot();
    const rating = offlineRating(before, card.id, 1, lapseTime);
    expect(applyUserOfflineChange(collectionOf(db, "learner"), rating, lapseTime + 1).ok).toBe(
      true,
    );
    const rated = snapshot();
    expect(rated.cards.find(({ id }) => id === card.id)?.scheduling.suspended).toBe(true);
    expect(rated.notes.find(({ id }) => id === noteId)?.tags).toEqual(["leech"]);
    for (const tags of retagged
      ? [["independent"], ["independent", "leech"]]
      : [["independent", "leech"]]) {
      data(updateCollectionNote(collectionOf(db, "learner"), { noteId, tags }));
    }
    const undo = offlineUndo(rating, rated.cursor.revision);
    const result = applyUserOfflineChange(collectionOf(db, "learner"), undo, lapseTime + 2);
    const after = snapshot();
    if (retagged) {
      expect(result).toMatchObject({ ok: false, code: "OFFLINE_REVIEW_CONFLICT" });
      expect(after.cards).toEqual(rated.cards);
      expect(after.notes.find(({ id }) => id === noteId)?.tags).toEqual(["independent", "leech"]);
      expect(loadCardReviewHistory(db, cursor.collectionId, card.id)[0]?.undoneAt).toBeNull();
    } else {
      expect(result.ok).toBe(true);
      expect(after.cards.find(({ id }) => id === card.id)?.scheduling).toEqual(
        before.cards.find(({ id }) => id === card.id)?.scheduling,
      );
      expect(after.notes.find(({ id }) => id === noteId)?.tags).toEqual(["independent"]);
      expect(loadCardReviewHistory(db, cursor.collectionId, card.id)[0]?.undoneAt).toBe(
        lapseTime + 2,
      );
    }
  },
);

test.each([
  { change: { kind: "trash" }, tags: [], trashed: true },
  { change: { kind: "tags", add: ["leech"], remove: [] }, tags: ["leech"], trashed: false },
] as const)(
  "a Note change that depends on an offline leech rating and its Undo is not concurrent with them ($change.kind)",
  async ({ change, tags, trashed }) => {
    const { db, defaultPresetId, defaultDeckId, noteId, cursor } = await setup();
    const snapshot = () => data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin));
    const initial = snapshot();
    const card = initial.cards.find((row) => row.noteId === noteId);
    const preset = initial.deckPresets.find(({ id }) => id === defaultPresetId);
    if (!card || !preset) throw new Error("Missing initial Card or preset");
    writeCommand(db, cursor.collectionId, {
      type: "deck_preset.update",
      payload: { id: preset.id, config: { ...preset.config, leechThreshold: 1 } },
    });
    expect(
      (
        await rateStudyCard(collectionOf(db, "learner"), {
          deckId: defaultDeckId,
          cardId: card.id,
          now: answerTime,
          durationMs: 100,
          rating: 4,
        })
      ).ok,
    ).toBe(true);
    const lapseTime = Date.UTC(2050, 0, 20);
    // The device saves all three against one checkpoint: rate into a Leech, Undo, then edit.
    const before = snapshot();
    const { syncEpoch } = before.cursor;
    if (!syncEpoch) throw new Error("No sync history");
    const rating = offlineRating(before, card.id, 1, lapseTime);
    const undo = offlineUndo(rating);
    const noteChange: PendingNoteChange = {
      version: 2,
      operationId: `note-${change.kind}`,
      collectionId: before.cursor.collectionId,
      syncEpoch,
      baseRevision: before.cursor.revision,
      command: {
        type: "note.offline_change",
        payload: {
          id: noteId,
          change,
          dependsOn: [rating.operationId, undo.operationId],
          resolution: false,
        },
      },
    };

    expect(applyUserOfflineChange(collectionOf(db, "learner"), rating, lapseTime + 1).ok).toBe(
      true,
    );
    expect(snapshot().notes.find(({ id }) => id === noteId)?.tags).toEqual(["leech"]);
    expect(applyUserOfflineChange(collectionOf(db, "learner"), undo, lapseTime + 2).ok).toBe(true);
    expect(snapshot().notes.find(({ id }) => id === noteId)?.tags).toEqual([]);
    expect(
      applyUserOfflineChange(collectionOf(db, "learner"), noteChange, lapseTime + 3),
    ).toMatchObject({
      ok: true,
    });

    const after = snapshot();
    const note = after.notes.find(({ id }) => id === noteId);
    expect(note?.tags).toEqual(tags);
    expect(note?.trashedAt !== null).toBe(trashed);
  },
);

test("replays and recovers an older rating without a load witness", async () => {
  const { db, noteId } = await setup();
  const before = data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin));
  const card = before.cards.find((row) => row.noteId === noteId);
  const { collectionId, revision: baseRevision, syncEpoch } = before.cursor;
  if (!card || !syncEpoch) throw new Error("Offline Card checkpoint missing");
  const { command } = pendingRatingV4Legacy;
  const legacy = {
    ...pendingRatingV4Legacy,
    collectionId,
    baseRevision,
    syncEpoch,
    command: {
      ...command,
      payload: {
        ...command.payload,
        cardId: card.id,
        targetDeckId: card.deckId,
        before: command.payload.before
          .replace("<deck-id>", card.deckId)
          .replace("<generation-key>", card.generationKey)
          .replace("<note-id>", noteId),
      },
    },
  };
  const first = applyUserOfflineChange(collectionOf(db, "learner"), legacy, afterRollover);
  if (!first.ok) throw new Error(first.error);
  expect(first.receipt.replayed).toBe(false);
  expect(
    applyUserOfflineChange(collectionOf(db, "learner"), legacy, afterRollover + 86_400_000),
  ).toEqual({
    ...first,
    receipt: { ...first.receipt, replayed: true },
  });
  expect(
    data(
      reseedUserCollection(collectionOf(db, "learner"), origin, {
        ...before.cursor,
        pending: [legacy],
      }),
    ).verified,
  ).toEqual([{ ...first.receipt, replayed: true }]);
});

test("replays a dependent Review at its earlier device due date even after a verified Sibling burial", async () => {
  const { db, defaultDeckId, defaultPresetId, cursor } = await setup();
  const snapshot = () => data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin));
  const seed = snapshot();
  const preset = seed.deckPresets.find(({ id }) => id === defaultPresetId);
  const reversed = seed.noteTypes.find(({ builtInKind }) => builtInKind === "basic_reversed");
  const basic = seed.noteTypes.find(({ builtInKind }) => builtInKind === "basic");
  if (!preset || !reversed || !basic) throw new Error("Missing study fixture");
  writeCommand(db, cursor.collectionId, {
    type: "deck_preset.update",
    payload: { id: preset.id, config: { ...preset.config, newPerDay: 1 } },
  });
  const add = async (Front: string, noteTypeId: string) =>
    data(
      await createCollectionNote(collectionOf(db, "learner"), {
        deckId: defaultDeckId,
        noteTypeId,
        fields: { Front, Back: "Answer" },
        tags: [],
      }),
    ).generatedCards;
  const [a, b] = await add("Sibling sequence", reversed.id);
  const [independent] = await add("Introduced on another device", basic.id);
  const [load] = await add("Moves into the same due day", basic.id);
  if (!a || !b || !independent || !load) throw new Error("Missing Cards");
  const downloaded = snapshot();
  const card = downloaded.cards.find(({ id }) => id === a.id);
  if (!card) throw new Error("Missing rated Card");
  const rawA = offlineRating(downloaded, a.id, 4);
  // The saved device load makes the earliest day in the fuzz window cheapest.
  const dayLoad = Object.fromEntries(
    Array.from({ length: 40 }, (_, index) => [addStudyDays(answerDay, index + 1), index + 1]),
  );
  const localA = scheduleReview({
    card,
    rating: 4,
    durationMs: 900,
    siblings: downloaded.cards,
    context: {
      ...buildScheduleContextForCard(
        { ...downloaded, presets: downloaded.deckPresets, studyDay: answerDay },
        card,
        answerTime,
      ),
      loadByDay: dayLoad,
    },
  });
  const deviceDue = localA.nextScheduling.dueDay;
  if (!deviceDue) throw new Error("Easy should graduate to an interday Review");
  const first = {
    ...rawA,
    command: {
      ...rawA.command,
      payload: { ...rawA.command.payload, dayLoad, buriedSiblingIds: [b.id] },
    },
  };
  const afterA = {
    ...downloaded,
    cards: downloaded.cards.map((row) => {
      if (row.id === a.id) return { ...row, scheduling: localA.nextScheduling };
      return row.id === b.id
        ? { ...row, scheduling: buryCard(row.scheduling, answerDay, "sibling") }
        : row;
    }),
  };
  const siblingTime = Date.UTC(2050, 0, 2, 9);
  const siblingDay = "2050-01-02";
  const rawB = offlineRating(afterA, b.id, 1, siblingTime);
  const bury = {
    ...rawB,
    command: {
      ...rawB.command,
      payload: {
        ...rawB.command.payload,
        buriedSiblingIds: [a.id],
        dependsOn: [first.operationId],
      },
    },
  };
  const nextTime = getStudyDayStartAt(deviceDue, downloaded.collection) + 3_600_000;
  const rawNext = offlineRating(
    {
      ...afterA,
      cards: afterA.cards.map((row) =>
        row.id === a.id
          ? { ...row, scheduling: buryCard(row.scheduling, siblingDay, "sibling") }
          : row,
      ),
    },
    a.id,
    4,
    nextTime,
  );

  const offset = diffStudyDays(answerDay, deviceDue);
  writeCommand(db, cursor.collectionId, {
    type: "card.set_due_date",
    payload: {
      cardIds: [load.id],
      minOffsetDays: offset,
      maxOffsetDays: offset,
      updateInterval: false,
    },
  });
  expect(
    (
      await rateStudyCard(collectionOf(db, "learner"), {
        deckId: defaultDeckId,
        cardId: independent.id,
        now: answerTime,
        durationMs: 90,
        rating: 1,
      })
    ).ok,
  ).toBe(true);
  const instanceDue = data(
    await revealStudyCard(collectionOf(db, "learner"), {
      cardId: a.id,
      deckId: defaultDeckId,
      now: answerTime,
    }),
  ).ratingPreviews[4].dueDay;
  if (!instanceDue) throw new Error("Missing Instance due day");
  expect(instanceDue > deviceDue).toBe(true);
  // Both devices independently introduced one Card against the same limit of one.
  expect(applyUserOfflineChange(collectionOf(db, "learner"), first, afterRollover)).toMatchObject({
    ok: true,
    receipt: { reviewDue: { dueAt: null, dueDay: instanceDue } },
  });
  expect(applyUserOfflineChange(collectionOf(db, "learner"), bury, siblingTime + 1)).toMatchObject({
    ok: true,
  });
  const follow = (dependsOn: string[]) =>
    applyUserOfflineChange(
      collectionOf(db, "learner"),
      {
        ...rawNext,
        command: { ...rawNext.command, payload: { ...rawNext.command.payload, dependsOn } },
      },
      nextTime + 1,
    );
  expect(follow([first.operationId])).toMatchObject({ ok: false, code: "OFFLINE_REVIEW_CONFLICT" });
  expect(follow([first.operationId, bury.operationId])).toMatchObject({ ok: true });
  expect(loadCardReviewHistory(db, cursor.collectionId, a.id)[0]).toMatchObject({
    reviewedAt: nextTime,
    studyDay: deviceDue,
    kind: "review",
    scheduledDaysBefore: diffStudyDays(answerDay, instanceDue),
  });
});

test("replays cross-Deck sibling burial with the Review and canonical delta", async () => {
  const { db, defaultDeckId, defaultPresetId, cursor } = await setup();
  const snapshot = () => data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin));
  const reversed = snapshot().noteTypes.find(({ builtInKind }) => builtInKind === "basic_reversed");
  if (!reversed) throw new Error("No reversible Note Type");
  const {
    generatedCards: [card, sibling],
  } = data(
    await createCollectionNote(collectionOf(db, "learner"), {
      deckId: defaultDeckId,
      noteTypeId: reversed.id,
      fields: { Front: "One side", Back: "The other side" },
      tags: [],
    }),
  );
  if (!card || !sibling) throw new Error("No Sibling Cards");
  writeCommand(db, cursor.collectionId, {
    type: "deck.create",
    payload: {
      id: "other-home",
      name: "Other Home",
      parentDeckId: null,
      presetId: defaultPresetId,
    },
  });
  writeCommand(db, cursor.collectionId, {
    type: "card.bulk_change_home_deck",
    payload: { cardIds: [sibling.id], targetDeckId: "other-home" },
  });
  const base = snapshot();
  const edit = offlineRating(base, card.id);
  expect(applyUserOfflineChange(collectionOf(db, "learner"), edit, afterRollover)).toMatchObject({
    ok: false,
    code: "OFFLINE_REVIEW_CONFLICT",
  });
  expect(snapshot().cursor.revision).toBe(base.cursor.revision);
  const withBurial = {
    ...edit,
    command: {
      ...edit.command,
      payload: { ...edit.command.payload, buriedSiblingIds: [sibling.id] },
    },
  };
  expect(
    applyUserOfflineChange(collectionOf(db, "learner"), withBurial, afterRollover),
  ).toMatchObject({
    ok: true,
  });
  expect(data(getUserCollectionChanges(collectionOf(db, "learner"), base.cursor))).toMatchObject({
    kind: "changes",
    cards: {
      upserts: expect.arrayContaining([
        expect.objectContaining({
          id: sibling.id,
          deckId: "other-home",
          scheduling: expect.objectContaining({
            buriedUntilDay: "2050-01-01",
            buryKind: "sibling",
          }),
        }),
      ]),
    },
  });
});

test("invalid times and changed effective rules hold the rating without a Review or receipt", async () => {
  const { db, noteId, defaultPresetId, cursor } = await setup();
  const before = data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin));
  const card = before.cards.find((card) => card.noteId === noteId);
  const preset = before.deckPresets.find(({ id }) => id === defaultPresetId);
  if (!card || !preset) throw new Error("Missing study fixture");
  const edit = offlineRating(before, card.id);
  for (const timing of [{ reviewedAt: afterRollover + 86_400_000 }, { studyDay: "2050-01-02" }]) {
    expect(
      applyUserOfflineChange(
        collectionOf(db, "learner"),
        { ...edit, command: { ...edit.command, payload: { ...edit.command.payload, ...timing } } },
        afterRollover,
      ),
    ).toMatchObject({ ok: false, code: "OFFLINE_REVIEW_CONFLICT" });
  }
  writeCommand(db, cursor.collectionId, {
    type: "deck_preset.update",
    payload: { id: preset.id, config: { ...preset.config, learningStepsMinutes: [2, 12] } },
  });
  const held = applyUserOfflineChange(collectionOf(db, "learner"), edit, afterRollover);
  expect(held).toMatchObject({
    ok: false,
    code: "OFFLINE_REVIEW_CONFLICT",
    error: "The effective Deck study rules changed on the Instance.",
  });
  expect(loadCardReviewHistory(db, cursor.collectionId, card.id)).toEqual([]);
  const recovery = data(
    reseedUserCollection(collectionOf(db, "learner"), origin, {
      ...before.cursor,
      pending: [edit],
    }),
  );
  expect(recovery.verified).toEqual([]);
});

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
  const before = data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin));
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
  expect(applyUserOfflineChange(collectionOf(db, "learner"), edit)).toMatchObject({
    ok: false,
    code: "OFFLINE_NOTE_CONFLICT",
  });
  expect(data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin))).toEqual(before);
});

test.each([
  { tagEdit: "queued", tags: ["study::math"] },
  { tagEdit: "applied", tags: ["study::math"] },
  { tagEdit: "converged", tags: ["study::math"] },
  { tagEdit: "conflicted", tags: [] },
] as const)(
  "conversion preserves canonical Tags when the independent Tag edit is $tagEdit",
  async ({ tagEdit, tags }) => {
    const { db, noteId, cursor } = await setup();
    const snapshot = () => data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin));
    const before = snapshot();
    const note = before.notes.find(({ id }) => id === noteId);
    const card = before.cards.find((row) => row.noteId === noteId);
    const target = before.noteTypes.find(({ builtInKind }) => builtInKind === "basic_type_in");
    const targetKey = target?.cardTemplates[0]?.id;
    if (!cursor.syncEpoch || !note || !card || !target || !targetKey)
      throw new Error("Missing conversion inputs");

    const offlineTag = pending(cursor, noteId, "tag-add");
    const applyTag = () =>
      applyUserOfflineChange(collectionOf(db, "learner"), {
        ...offlineTag,
        command: {
          ...offlineTag.command,
          payload: {
            ...offlineTag.command.payload,
            change: { kind: "tags", add: ["study::math"], remove: [] },
          },
        },
      });
    const updateTags = (kind: "addTags" | "removeTags") =>
      executeCollectionCommand(
        db,
        {
          schemaVersion: 1,
          operationId: `instance-${kind}`,
          collectionId: cursor.collectionId,
          baseRevision: snapshot().cursor.revision,
          command: {
            type: "note.bulk_update_tags",
            payload: { noteIds: [noteId], [kind]: ["study::math"] },
          },
        },
        { actorUserId: "learner" },
      );

    if (tagEdit === "converged" || tagEdit === "conflicted")
      expect(updateTags("addTags").ok).toBe(true);
    if (tagEdit === "conflicted") expect(updateTags("removeTags").ok).toBe(true);
    if (tagEdit !== "queued") {
      const result = applyTag();
      if (tagEdit === "conflicted")
        expect(result).toMatchObject({ ok: false, code: "OFFLINE_NOTE_CONFLICT" });
      else expect(result.ok).toBe(true);
    }

    const convert: PendingNoteAuthoring = {
      version: 3,
      operationId: "convert-note",
      collectionId: cursor.collectionId,
      syncEpoch: cursor.syncEpoch,
      baseRevision: cursor.revision,
      command: {
        type: "note.offline_author",
        payload: {
          id: noteId,
          noteTypeId: target.id,
          noteTypeName: target.name,
          noteTypeUpdatedAt: target.updatedAt,
          fields: { Front: "Question", Back: "Answer" },
          tags: ["study::math"],
          dependsOn: [],
          cards: [],
          intent: {
            kind: "convert",
            sourceNoteTypeId: note.noteTypeId,
            fieldMapping: { Front: "Front", Back: "Back" },
            templateMapping: { [card.generationKey]: targetKey },
          },
          transitions: [
            {
              id: card.id,
              generationKey: targetKey,
              deckId: card.deckId,
              trashed: false,
              trashReason: null,
            },
          ],
        },
      },
    };
    expect(applyUserOfflineChange(collectionOf(db, "learner"), convert).ok).toBe(true);
    if (tagEdit === "queued") expect(applyTag().ok).toBe(true);
    const after = snapshot();
    expect(after.notes).toMatchObject([{ id: noteId, noteTypeId: target.id, tags }]);
    expect(after.cards).toMatchObject([
      {
        id: card.id,
        noteId,
        generationKey: targetKey,
        trashedAt: null,
        scheduling: card.scheduling,
      },
    ]);
  },
);

test("offline commands require the history marker at the Collection command boundary", async () => {
  const { db, noteId, cursor } = await setup();
  const edit = pending(cursor, noteId, "Offline edit");
  const envelope = offlineCommandEnvelope(edit);
  const executeWithoutMarker = () =>
    executeCollectionCommand(db, envelope, { actorUserId: "learner" });
  expect(executeWithoutMarker()).toMatchObject({ ok: false, code: "STALE_BASE_REVISION" });
  expect(applyUserOfflineChange(collectionOf(db, "learner"), edit).ok).toBe(true);
  expect(executeWithoutMarker()).toMatchObject({ ok: false, code: "STALE_BASE_REVISION" });
});

test("expired cursors reseed at a fresh checkpoint, verifying retained receipts but not assuming the rest are safe", async () => {
  const { db, noteId, cursor } = await setup();
  const accepted = pending(cursor, noteId, "Accepted edit");
  const queued = pending(cursor, noteId, "Queued edit");
  const applied = applyUserOfflineChange(collectionOf(db, "learner"), accepted);
  if (!applied.ok) throw new Error(applied.error);
  for (let number = 1; number <= 500; number++) {
    data(
      updateCollectionNote(collectionOf(db, "learner"), {
        noteId,
        fields: { Front: "Accepted edit", Back: `Answer ${number}` },
      }),
    );
  }
  expect(data(getUserCollectionChanges(collectionOf(db, "learner"), cursor))).toEqual({
    kind: "reseed-required",
  });
  const recover = (pending: readonly PendingNoteChange[]) =>
    data(reseedUserCollection(collectionOf(db, "learner"), origin, { ...cursor, pending }));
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

test("a recovery request submits at most as many Pending Changes as a device queues", async () => {
  const { db, cursor } = await setup();
  const recover = (count: number) =>
    reseedUserCollection(collectionOf(db, "learner"), origin, {
      ...cursor,
      pending: Array.from({ length: count }, () => ({})),
    });
  expect(recover(MAX_PENDING_CHANGES)).toMatchObject({ ok: true });
  expect(recover(MAX_PENDING_CHANGES + 1)).toMatchObject({ ok: false, status: 400 });
});

test("an Instance restart preserves history, but a restored history rejects the same numeric revision and verifies only surviving receipts", async () => {
  const { db, dataDir, noteId } = await setup();
  db.sqlite.run("UPDATE instance_sync_history SET marker = 'backup:old' WHERE id = 1");
  const cursor = data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin)).cursor;
  const accepted = pending(cursor, noteId, "Before restore");
  expect(applyUserOfflineChange(collectionOf(db, "learner"), accepted).ok).toBe(true);
  const before = data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin)).cursor;
  db.close();
  const reopened = open(dataDir);
  migrateDatabase(reopened);
  expect(data(getUserCollectionChanges(collectionOf(reopened, "learner"), before))).toMatchObject({
    kind: "changes",
    cursor: before,
  });
  // Restore prep sets a distinct marker even if receipts survived.
  rotateInstanceSyncHistory(reopened);
  const queued = pending(before, noteId, "Queued in the old history");
  expect(data(getUserCollectionChanges(collectionOf(reopened, "learner"), before))).toEqual({
    kind: "reseed-required",
  });
  for (const edit of [accepted, queued]) {
    expect(applyUserOfflineChange(collectionOf(reopened, "learner"), edit)).toMatchObject({
      ok: false,
      status: 409,
    });
  }
  const recovered = data(
    reseedUserCollection(collectionOf(reopened, "learner"), origin, {
      ...before,
      pending: [accepted, queued],
    }),
  );
  // A surviving receipt proves the change is in the restored data. A Note edit needs the
  // history since its checkpoint, which the restore broke, so it is not replayable.
  expect(recovered).toMatchObject({
    sameInstanceHistory: false,
    verified: [{ operationId: accepted.operationId, replayed: true }],
    replayable: [],
    snapshot: { cursor: { revision: before.revision } },
  });
  expect(recovered.snapshot.cursor.syncEpoch).not.toBe(before.syncEpoch);
});

test("after a cold restore, a lost Review replays exactly once and a surviving one is not repeated", async () => {
  const { db, dataDir, noteId, defaultDeckId } = await setup();
  const basic = data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin)).noteTypes.find(
    ({ builtInKind }) => builtInKind === "basic",
  );
  if (!basic) throw new Error("No Basic Note Type");
  data(
    await createCollectionNote(collectionOf(db, "learner"), {
      deckId: defaultDeckId,
      noteTypeId: basic.id,
      fields: { Front: "Second question", Back: "Second answer" },
      tags: [],
    }),
  );
  const seeded = data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin));
  const [first, second] = seeded.cards;
  if (!first || !second) throw new Error("Cards missing");
  const beforeBackup = offlineRating(seeded, first.id);
  const afterBackup = offlineRating(seeded, second.id);
  const edit = pending(seeded.cursor, noteId, "Saved before the restore");
  const accepted = applyUserOfflineChange(collectionOf(db, "learner"), beforeBackup, afterRollover);
  if (!accepted.ok) throw new Error(accepted.error);
  db.close();
  const backup = dirs.create();
  cpSync(dataDir, backup, { recursive: true });

  const live = open(dataDir);
  expect(applyUserOfflineChange(collectionOf(live, "learner"), afterBackup, afterRollover).ok).toBe(
    true,
  );
  const lost = data(getUserCollectionSnapshot(collectionOf(live, "learner"), origin));
  // Saved against a checkpoint the restored Instance never reached.
  const pastRestore = { ...offlineRating(lost, first.id), operationId: "past-restore" };

  const restored = open(backup);
  migrateDatabase(restored);
  rotateInstanceSyncHistory(restored);
  const recovered = data(
    reseedUserCollection(collectionOf(restored, "learner"), origin, {
      ...seeded.cursor,
      pending: [beforeBackup, afterBackup, edit, pastRestore],
    }),
  );
  expect(recovered).toMatchObject({
    sameInstanceHistory: false,
    verified: [{ ...accepted.receipt, replayed: true }],
    replayable: [afterBackup.operationId],
  });
  const syncEpoch = recovered.snapshot.cursor.syncEpoch;
  if (!syncEpoch) throw new Error("No restored history");
  // The device replays the lost Review in the restored history.
  const replay = { ...afterBackup, syncEpoch };
  expect(
    applyUserOfflineChange(collectionOf(restored, "learner"), replay, afterRollover),
  ).toMatchObject({
    ok: true,
    receipt: { replayed: false },
  });
  expect(
    applyUserOfflineChange(collectionOf(restored, "learner"), replay, afterRollover),
  ).toMatchObject({
    ok: true,
    receipt: { replayed: true },
  });
  const reviews = (cardId: string) =>
    loadCardReviewHistory(restored, seeded.collection.id, cardId).map(({ id }) => id);
  expect(reviews(first.id)).toEqual([beforeBackup.command.payload.id]);
  expect(reviews(second.id)).toEqual([afterBackup.command.payload.id]);
});
