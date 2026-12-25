import { afterEach, expect, test } from "bun:test";
import {
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  getCollectionOverview,
  loadCardReviewHistory,
  migrateDatabase,
  openDatabase,
  rotateInstanceSyncHistory,
  user,
} from "@openstudy/db";
import {
  COLLECTION_PULL_VERSION,
  type CollectionSnapshot,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  type DomainCommand,
  OFFLINE_RATING_VERSION,
  OFFLINE_STUDY_SETTINGS_VERSION,
  OFFLINE_TRASH_VERSION,
  type OfflineStudySettingsChange,
  type PendingRating,
  type PendingStudySettingsChange,
  type PendingTrashChange,
} from "@openstudy/domain";
import {
  buildScheduleContextForCard,
  getStudyDay,
  offlineCardPrecondition,
  offlineStudyRules,
  planOfflineRating,
} from "@openstudy/scheduler";
import { createCollectionNote } from "./collection-service";
import { getUserCollectionSnapshot, reseedUserCollection } from "./collection-snapshot-service";
import { applyUserOfflineChange, getUserCollectionChanges } from "./collection-sync-service";
import { collectionOf, createTempDirTracker } from "./test-helpers";

const origin = "https://openstudy.test";
const dirs = createTempDirTracker("openstudy-settings-");
const connections: ReturnType<typeof openDatabase>[] = [];
const now = Date.UTC(2050, 0, 2, 12);

afterEach(() => {
  for (const connection of connections.splice(0)) connection.close();
  dirs.cleanup();
});

function data<T>(result: { ok: true; data: T } | { ok: false; error: string }): T {
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

function setup(seed: { readonly timezone?: string } = { timezone: "UTC" }) {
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
  const seeded = ensureUserCollectionSeeded(db, "learner", { ...seed, dayRolloverHour: 4 });
  const snapshot = () => data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin));
  function online(command: DomainCommand) {
    const result = executeCollectionCommand(
      db,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        collectionId: snapshot().collection.id,
        operationId: crypto.randomUUID(),
        command,
      },
      { actorUserId: "learner", now: now - 1_000 },
    );
    if (!result.ok) throw new Error(result.message);
  }
  return { db, ...seeded, snapshot, online };
}

function offline(
  { cursor }: CollectionSnapshot,
  change: OfflineStudySettingsChange,
  dependsOn: readonly string[] = [],
): PendingStudySettingsChange {
  if (!cursor.syncEpoch) throw new Error("No sync epoch");
  return {
    version: OFFLINE_STUDY_SETTINGS_VERSION,
    operationId: crypto.randomUUID(),
    collectionId: cursor.collectionId,
    baseRevision: cursor.revision,
    syncEpoch: cursor.syncEpoch,
    command: { type: "study_settings.offline_change", payload: { change, dependsOn } },
  };
}

function presetValues(snapshot: CollectionSnapshot, id: string) {
  const preset = snapshot.deckPresets.find((row) => row.id === id);
  if (!preset) throw new Error(`No Deck Preset ${id}`);
  return { name: preset.name, config: preset.config };
}

test("accepts an offline Deck Preset edit once and pulls it back", () => {
  const { db, defaultPresetId, snapshot } = setup();
  const seed = snapshot();
  const before = presetValues(seed, defaultPresetId);
  const after = {
    name: "Exam prep",
    config: {
      ...before.config,
      newPerDay: 7,
      easyDays: { ...before.config.easyDays, sat: 0.25, sun: 0 },
    },
  };
  const edit = offline(seed, {
    kind: "deck_preset_update",
    presetId: defaultPresetId,
    before,
    after,
  });

  const first = applyUserOfflineChange(collectionOf(db, "learner"), edit, now);
  const retry = applyUserOfflineChange(collectionOf(db, "learner"), edit, now + 1_000);

  expect(first).toMatchObject({ ok: true, receipt: { replayed: false } });
  expect(retry).toMatchObject({ ok: true, receipt: { replayed: true } });
  const pull = data(
    getUserCollectionChanges(collectionOf(db, "learner"), seed.cursor, COLLECTION_PULL_VERSION),
  );
  if (pull.kind !== "changes") throw new Error("Expected incremental changes");
  expect(pull.deckPresets.upserts).toMatchObject([
    {
      id: defaultPresetId,
      name: "Exam prep",
      config: { newPerDay: 7, easyDays: { sat: 0.25, sun: 0 } },
    },
  ]);
});

test("merges independent Deck Preset fields and rejects a concurrent edit to the same field", () => {
  const { db, defaultPresetId, snapshot, online } = setup();
  const seed = snapshot();
  const before = presetValues(seed, defaultPresetId);
  online({
    type: "deck_preset.update",
    payload: {
      id: defaultPresetId,
      config: { ...before.config, reviewsPerDay: 123, newPerDay: 11 },
    },
  });
  const independent = offline(seed, {
    kind: "deck_preset_update",
    presetId: defaultPresetId,
    before,
    after: {
      ...before,
      config: { ...before.config, easyDays: { ...before.config.easyDays, sun: 0 } },
    },
  });
  const sameField = offline(seed, {
    kind: "deck_preset_update",
    presetId: defaultPresetId,
    before,
    after: { ...before, config: { ...before.config, newPerDay: 3 } },
  });

  expect(applyUserOfflineChange(collectionOf(db, "learner"), independent, now)).toMatchObject({
    ok: true,
  });
  expect(applyUserOfflineChange(collectionOf(db, "learner"), sameField, now)).toMatchObject({
    ok: false,
    status: 409,
    code: "OFFLINE_SETTINGS_CONFLICT",
  });
  expect(presetValues(snapshot(), defaultPresetId).config).toMatchObject({
    newPerDay: 11,
    reviewsPerDay: 123,
    easyDays: { sun: 0 },
  });
});

function deckSettings(snapshot: CollectionSnapshot, id: string) {
  const deck = snapshot.decks.find((row) => row.id === id);
  if (!deck) throw new Error(`No Deck ${id}`);
  return { presetId: deck.presetId, overrides: deck.overrides };
}

test("offline Deck Preset deletion keeps Default protection and reassignment rules", () => {
  const { db, defaultPresetId, defaultDeckId, snapshot, online } = setup();
  const config = presetValues(snapshot(), defaultPresetId).config;
  online({
    type: "deck.create",
    payload: { id: "deck-a", parentDeckId: null, name: "A", presetId: defaultPresetId },
  });
  online({
    type: "deck_preset.create",
    payload: { id: "shared", name: "Shared", config },
  });
  const seed = snapshot();

  const createPreset = offline(seed, {
    kind: "deck_preset_create",
    presetId: "local",
    after: { name: "Local", config },
  });
  const assign = offline(
    seed,
    {
      kind: "deck_settings",
      deckId: "deck-a",
      before: deckSettings(seed, "deck-a"),
      after: { ...deckSettings(seed, "deck-a"), presetId: "local" },
    },
    [createPreset.operationId],
  );
  const deleteLocal = offline(
    seed,
    {
      kind: "deck_preset_delete",
      presetId: "local",
      before: { name: "Local", config },
      reassignedDeckIds: ["deck-a"],
    },
    [assign.operationId],
  );
  const deleteDefault = offline(seed, {
    kind: "deck_preset_delete",
    presetId: defaultPresetId,
    before: presetValues(seed, defaultPresetId),
    reassignedDeckIds: [defaultDeckId, "deck-a"],
  });
  const deleteShared = offline(seed, {
    kind: "deck_preset_delete",
    presetId: "shared",
    before: presetValues(seed, "shared"),
    reassignedDeckIds: [],
  });

  expect(applyUserOfflineChange(collectionOf(db, "learner"), deleteLocal, now)).toMatchObject({
    ok: false,
    code: "OFFLINE_DEPENDENCY_UNVERIFIED",
  });
  for (const edit of [createPreset, assign]) {
    expect(applyUserOfflineChange(collectionOf(db, "learner"), edit, now)).toMatchObject({
      ok: true,
    });
  }
  expect(deckSettings(snapshot(), "deck-a").presetId).toBe("local");
  expect(applyUserOfflineChange(collectionOf(db, "learner"), deleteLocal, now)).toMatchObject({
    ok: true,
  });
  expect(applyUserOfflineChange(collectionOf(db, "learner"), deleteDefault, now)).toMatchObject({
    ok: false,
    code: "INVARIANT_VIOLATION",
  });
  // Another device assigned a Deck to the Preset this device deleted.
  online({ type: "deck.update", payload: { id: defaultDeckId, presetId: "shared" } });
  expect(applyUserOfflineChange(collectionOf(db, "learner"), deleteShared, now)).toMatchObject({
    ok: false,
    code: "OFFLINE_SETTINGS_CONFLICT",
  });

  const current = snapshot();
  expect(current.deckPresets.map(({ id }) => id).sort()).toEqual(
    [defaultPresetId, "shared"].sort(),
  );
  expect(deckSettings(current, "deck-a").presetId).toBe(defaultPresetId);
  expect(deckSettings(current, defaultDeckId).presetId).toBe("shared");
});

test("applies a Deck Preset to subdecks atomically unless the subtree changed", () => {
  const { db, defaultPresetId, snapshot, online } = setup();
  const config = presetValues(snapshot(), defaultPresetId).config;
  online({ type: "deck_preset.create", payload: { id: "exam", name: "Exam", config } });
  for (const [id, parentDeckId] of [
    ["root", null],
    ["child", "root"],
    ["grandchild", "child"],
  ] as const) {
    online({
      type: "deck.create",
      payload: { id, parentDeckId, name: id, presetId: defaultPresetId },
    });
  }
  const seed = snapshot();
  const subtree = { root: defaultPresetId, child: defaultPresetId, grandchild: defaultPresetId };
  const applyRoot = offline(seed, {
    kind: "deck_preset_apply_to_subdecks",
    deckId: "root",
    presetId: "exam",
    before: subtree,
  });
  const applyChild = offline(seed, {
    kind: "deck_preset_apply_to_subdecks",
    deckId: "child",
    presetId: defaultPresetId,
    before: { child: defaultPresetId, grandchild: defaultPresetId },
  });

  expect(applyUserOfflineChange(collectionOf(db, "learner"), applyRoot, now)).toMatchObject({
    ok: true,
  });
  expect(Object.keys(subtree).map((id) => deckSettings(snapshot(), id).presetId)).toEqual([
    "exam",
    "exam",
    "exam",
  ]);

  online({
    type: "deck.create",
    payload: { id: "new-child", parentDeckId: "child", name: "New", presetId: "exam" },
  });
  expect(applyUserOfflineChange(collectionOf(db, "learner"), applyChild, now)).toMatchObject({
    ok: false,
    code: "OFFLINE_SETTINGS_CONFLICT",
  });
  expect(
    ["child", "grandchild", "new-child"].map((id) => deckSettings(snapshot(), id).presetId),
  ).toEqual(["exam", "exam", "exam"]);
});

test("merges per-Deck overrides by field, including today-only limits", () => {
  const { db, defaultDeckId, snapshot, online } = setup();
  const seed = snapshot();
  const before = deckSettings(seed, defaultDeckId);
  online({
    type: "deck.update",
    payload: {
      id: defaultDeckId,
      overrides: { examDeadline: { targetDate: "2050-02-01", leadTimeDays: 2 } },
    },
  });
  const todayOnly = offline(seed, {
    kind: "deck_settings",
    deckId: defaultDeckId,
    before,
    after: {
      ...before,
      overrides: {
        ...before.overrides,
        todayDailyLimits: { newPerDay: 2, reviewsPerDay: 9, studyDay: "2050-01-02" },
        desiredRetention: 0.93,
      },
    },
  });
  const examDeadline = offline(seed, {
    kind: "deck_settings",
    deckId: defaultDeckId,
    before,
    after: {
      ...before,
      overrides: {
        ...before.overrides,
        examDeadline: { targetDate: "2050-03-01", leadTimeDays: 1 },
      },
    },
  });

  expect(applyUserOfflineChange(collectionOf(db, "learner"), todayOnly, now)).toMatchObject({
    ok: true,
  });
  expect(applyUserOfflineChange(collectionOf(db, "learner"), examDeadline, now)).toMatchObject({
    ok: false,
    code: "OFFLINE_SETTINGS_CONFLICT",
  });
  expect(deckSettings(snapshot(), defaultDeckId).overrides).toEqual({
    todayDailyLimits: { newPerDay: 2, reviewsPerDay: 9, studyDay: "2050-01-02" },
    desiredRetention: 0.93,
    examDeadline: { targetDate: "2050-02-01", leadTimeDays: 2 },
  });
});

function offlineRating(
  snapshot: CollectionSnapshot,
  cardId: string,
  reviewedAt: number,
  dependsOn: readonly string[] = [],
): PendingRating {
  const card = snapshot.cards.find(({ id }) => id === cardId);
  const { collectionId, revision: baseRevision, syncEpoch } = snapshot.cursor;
  if (!card || !syncEpoch) throw new Error("Offline Card checkpoint missing");
  const studyDay = getStudyDay(reviewedAt, snapshot.collection);
  const source = { ...snapshot, presets: snapshot.deckPresets, studyDay };
  const context = buildScheduleContextForCard(source, card, reviewedAt);
  return {
    version: OFFLINE_RATING_VERSION,
    operationId: crypto.randomUUID(),
    collectionId,
    baseRevision,
    syncEpoch,
    command: {
      type: "review.offline_rate",
      payload: {
        id: crypto.randomUUID(),
        cardId,
        targetDeckId: card.deckId,
        reviewedAt,
        studyDay,
        rating: 3,
        durationMs: 900,
        studyEarly: false,
        before: offlineCardPrecondition(card),
        rules: offlineStudyRules(source, card, card.deckId, context),
        buriedSiblingIds: [],
        dayLoad: planOfflineRating({ card, rating: 3, durationMs: 900, context }).dayLoad,
        dependsOn,
      },
    },
  };
}

async function newCard({ db, defaultDeckId, snapshot }: ReturnType<typeof setup>): Promise<string> {
  const basic = snapshot().noteTypes.find(({ builtInKind }) => builtInKind === "basic");
  if (!basic) throw new Error("No Basic Note Type");
  const { noteId } = data(
    await createCollectionNote(collectionOf(db, "learner"), {
      deckId: defaultDeckId,
      noteTypeId: basic.id,
      fields: { Front: "Question", Back: "Answer" },
      tags: [],
    }),
  );
  const cardId = snapshot().cards.find((card) => card.noteId === noteId)?.id;
  if (!cardId) throw new Error("No Card");
  return cardId;
}

/** Restarts the Instance as an upgrade from the release before Users chose a time zone. */
function upgradeWithServerTimezone(db: ReturnType<typeof openDatabase>, timezone: string) {
  db.sqlite.run("UPDATE instance_metadata SET schema_version = 22");
  migrateDatabase(db, { serverTimezone: timezone });
}

test("Study Day settings saved offline choose the time zone, UTC included", () => {
  for (const [timezone, dayRolloverHour] of [
    ["UTC", 6],
    ["Asia/Tokyo", 4],
  ] as const) {
    const { db, snapshot, collectionId } = setup({});
    const saved = offline(snapshot(), {
      kind: "collection_preferences",
      before: { timezone: "UTC", dayRolloverHour: 4 },
      after: { timezone, dayRolloverHour },
    });

    expect(applyUserOfflineChange(collectionOf(db, "learner"), saved, now)).toMatchObject({
      ok: true,
    });

    expect(getCollectionOverview(db, collectionId)).toMatchObject({
      timezoneAwaitingChoice: false,
      collection: { timezone, dayRolloverHour },
    });
  }
});

test("an offline rating is held, not recorded, until the User has chosen a time zone", async () => {
  const fixture = setup({});
  const { db, snapshot, collectionId } = fixture;
  const cardId = await newCard(fixture);
  const rating = offlineRating(snapshot(), cardId, now);

  expect(applyUserOfflineChange(collectionOf(db, "learner"), rating, now)).toMatchObject({
    ok: false,
    status: 422,
    error: "Choose your time zone before studying.",
  });
  expect(loadCardReviewHistory(db, collectionId, cardId)).toEqual([]);
});

test("the upgrade's time zone move reaches a replica and keeps what its device did on UTC", async () => {
  const fixture = setup();
  const { db, snapshot, collectionId } = fixture;
  const cardId = await newCard(fixture);
  const seed = snapshot();
  // 05:00 UTC is 21:00 the day before in Los Angeles, so the Study Days differ.
  const rating = offlineRating(seed, cardId, Date.UTC(2050, 0, 2, 5));
  const rollover = offline(seed, {
    kind: "collection_preferences",
    before: { timezone: "UTC", dayRolloverHour: 4 },
    after: { timezone: "UTC", dayRolloverHour: 6 },
  });

  upgradeWithServerTimezone(db, "America/Los_Angeles");

  const pull = data(
    getUserCollectionChanges(collectionOf(db, "learner"), seed.cursor, COLLECTION_PULL_VERSION),
  );
  if (pull.kind !== "changes") throw new Error("Expected incremental changes");
  expect(pull.collection).toMatchObject({ timezone: "America/Los_Angeles" });
  for (const pending of [rating, rollover]) {
    expect(applyUserOfflineChange(collectionOf(db, "learner"), pending, now)).toMatchObject({
      ok: true,
    });
  }
  expect(loadCardReviewHistory(db, collectionId, cardId)).toMatchObject([
    { studyDay: "2050-01-02" },
  ]);
  expect(snapshot().collection).toMatchObject({
    timezone: "America/Los_Angeles",
    dayRolloverHour: 6,
  });
});

test("a time zone chosen offline before the upgrade wins over its move, with the ratings made on it", async () => {
  const fixture = setup();
  const { db, snapshot, collectionId } = fixture;
  const cardId = await newCard(fixture);
  const seed = snapshot();
  const choice = offline(seed, {
    kind: "collection_preferences",
    before: { timezone: "UTC", dayRolloverHour: 4 },
    after: { timezone: "Asia/Tokyo", dayRolloverHour: 4 },
  });
  const onTokyo = { ...seed, collection: { ...seed.collection, timezone: "Asia/Tokyo" } };
  // 20:00 UTC is 05:00 the day after in Tokyo.
  const answeredAt = Date.UTC(2050, 0, 1, 20);
  const rating = offlineRating(onTokyo, cardId, answeredAt, [choice.operationId]);

  upgradeWithServerTimezone(db, "America/Los_Angeles");

  for (const pending of [choice, rating]) {
    expect(applyUserOfflineChange(collectionOf(db, "learner"), pending, now)).toMatchObject({
      ok: true,
    });
  }
  expect(snapshot().collection.timezone).toBe("Asia/Tokyo");
  expect(loadCardReviewHistory(db, collectionId, cardId)).toMatchObject([
    { studyDay: "2050-01-02" },
  ]);
});

test("the last of several time zones chosen offline before the upgrade wins, even after the server's own", () => {
  for (const last of ["UTC", "Asia/Tokyo"]) {
    const { db, snapshot } = setup();
    const seed = snapshot();
    const choose = (from: string, to: string, dependsOn: readonly string[] = []) =>
      offline(
        seed,
        {
          kind: "collection_preferences",
          before: { timezone: from, dayRolloverHour: 4 },
          after: { timezone: to, dayRolloverHour: 4 },
        },
        dependsOn,
      );
    const first = choose("UTC", "America/Los_Angeles");
    const second = choose("America/Los_Angeles", last, [first.operationId]);

    upgradeWithServerTimezone(db, "America/Los_Angeles");

    for (const pending of [first, second]) {
      expect(applyUserOfflineChange(collectionOf(db, "learner"), pending, now)).toMatchObject({
        ok: true,
      });
    }
    expect(snapshot().collection.timezone).toBe(last);
  }
});

test("after the upgrade move, a User's time zone choice makes a second pre-upgrade device conflict", async () => {
  const fixture = setup();
  const { db, snapshot, collectionId } = fixture;
  const cardId = await newCard(fixture);
  const seed = snapshot();
  const deviceAChoice = offline(seed, {
    kind: "collection_preferences",
    before: { timezone: "UTC", dayRolloverHour: 4 },
    after: { timezone: "America/Los_Angeles", dayRolloverHour: 4 },
  });
  const deviceBChoice = offline(seed, {
    kind: "collection_preferences",
    before: { timezone: "UTC", dayRolloverHour: 4 },
    after: { timezone: "Asia/Tokyo", dayRolloverHour: 4 },
  });
  // 05:00 UTC is 21:00 the day before in Los Angeles, so the Study Days differ.
  const deviceBRating = offlineRating(seed, cardId, Date.UTC(2050, 0, 2, 5));

  upgradeWithServerTimezone(db, "America/Los_Angeles");

  expect(applyUserOfflineChange(collectionOf(db, "learner"), deviceAChoice, now)).toMatchObject({
    ok: true,
  });
  expect(applyUserOfflineChange(collectionOf(db, "learner"), deviceBChoice, now)).toMatchObject({
    ok: false,
    status: 409,
    code: "OFFLINE_SETTINGS_CONFLICT",
  });
  expect(applyUserOfflineChange(collectionOf(db, "learner"), deviceBRating, now)).toMatchObject({
    ok: false,
    status: 409,
    code: "OFFLINE_REVIEW_CONFLICT",
  });
  expect(snapshot().collection.timezone).toBe("America/Los_Angeles");
  expect(loadCardReviewHistory(db, collectionId, cardId)).toEqual([]);
});

test("after the upgrade move, switching away and back online still blocks a pre-upgrade device's choice", () => {
  const { db, snapshot, online } = setup();
  const seed = snapshot();
  const staleChoice = offline(seed, {
    kind: "collection_preferences",
    before: { timezone: "UTC", dayRolloverHour: 4 },
    after: { timezone: "Asia/Tokyo", dayRolloverHour: 4 },
  });

  upgradeWithServerTimezone(db, "America/Los_Angeles");
  online({ type: "collection.update_preferences", payload: { timezone: "Europe/Paris" } });
  online({ type: "collection.update_preferences", payload: { timezone: "America/Los_Angeles" } });

  expect(applyUserOfflineChange(collectionOf(db, "learner"), staleChoice, now)).toMatchObject({
    ok: false,
    status: 409,
    code: "OFFLINE_SETTINGS_CONFLICT",
  });
  expect(snapshot().collection.timezone).toBe("America/Los_Angeles");
});

test("non-timezone preference edits after the upgrade move do not block a pre-upgrade device", async () => {
  const fixture = setup();
  const { db, snapshot, collectionId, online } = fixture;
  const cardId = await newCard(fixture);
  const seed = snapshot();
  const rating = offlineRating(seed, cardId, Date.UTC(2050, 0, 2, 5));
  const choice = offline(seed, {
    kind: "collection_preferences",
    before: { timezone: "UTC", dayRolloverHour: 4 },
    after: { timezone: "Asia/Tokyo", dayRolloverHour: 4 },
  });

  upgradeWithServerTimezone(db, "America/Los_Angeles");
  online({ type: "collection.update_preferences", payload: { trashRetentionDays: 14 } });

  for (const pending of [rating, choice]) {
    expect(applyUserOfflineChange(collectionOf(db, "learner"), pending, now)).toMatchObject({
      ok: true,
    });
  }
  expect(snapshot().collection).toMatchObject({ timezone: "Asia/Tokyo", trashRetentionDays: 14 });
  expect(loadCardReviewHistory(db, collectionId, cardId)).toMatchObject([
    { studyDay: "2050-01-02" },
  ]);
});

test("Study Day settings apply to later ratings without restamping earlier Reviews", async () => {
  const fixture = setup();
  const { db, snapshot } = fixture;
  const cardId = await newCard(fixture);
  // 02:00 UTC is still the previous Study Day with a 04:00 rollover.
  const earlier = Date.UTC(2050, 0, 2, 2);
  expect(
    applyUserOfflineChange(
      collectionOf(db, "learner"),
      offlineRating(snapshot(), cardId, earlier),
      now,
    ),
  ).toMatchObject({ ok: true });

  const seed = snapshot();
  const preferences = offline(seed, {
    kind: "collection_preferences",
    before: { timezone: "UTC", dayRolloverHour: 4 },
    after: { timezone: "UTC", dayRolloverHour: 0 },
  });
  // A rating made after the local change uses the device's updated rules.
  const projected = { ...seed, collection: { ...seed.collection, dayRolloverHour: 0 } };
  const later = offlineRating(projected, cardId, Date.UTC(2050, 0, 3, 2), [
    preferences.operationId,
  ]);

  expect(applyUserOfflineChange(collectionOf(db, "learner"), preferences, now)).toMatchObject({
    ok: true,
  });
  expect(
    applyUserOfflineChange(collectionOf(db, "learner"), later, Date.UTC(2050, 0, 3, 2, 1)),
  ).toMatchObject({
    ok: true,
  });
  expect(snapshot().collection).toMatchObject({ timezone: "UTC", dayRolloverHour: 0 });
  expect(
    loadCardReviewHistory(db, seed.collection.id, cardId).map(({ studyDay }) => studyDay),
  ).toEqual(expect.arrayContaining(["2050-01-01", "2050-01-03"]));
});

test("moving a Deck to Trash accepts a verified settings change from this device", () => {
  const { db, defaultPresetId, snapshot, online } = setup();
  online({
    type: "deck.create",
    payload: { id: "deck-a", name: "A", parentDeckId: null, presetId: defaultPresetId },
  });
  const seed = snapshot();
  if (!seed.cursor.syncEpoch) throw new Error("No sync epoch");
  const before = deckSettings(seed, "deck-a");
  const settings = offline(seed, {
    kind: "deck_settings",
    deckId: "deck-a",
    before,
    after: { ...before, overrides: { desiredRetention: 0.95 } },
  });
  expect(applyUserOfflineChange(collectionOf(db, "learner"), settings, now)).toMatchObject({
    ok: true,
  });
  const trash = (dependsOn: readonly string[]): PendingTrashChange => ({
    version: OFFLINE_TRASH_VERSION,
    operationId: crypto.randomUUID(),
    collectionId: seed.cursor.collectionId,
    baseRevision: seed.cursor.revision,
    syncEpoch: seed.cursor.syncEpoch as string,
    command: {
      type: "trash.offline_change",
      payload: { change: { kind: "trash_deck", id: "deck-a" }, dependsOn },
    },
  });

  expect(applyUserOfflineChange(collectionOf(db, "learner"), trash([]), now)).toMatchObject({
    ok: false,
    code: "OFFLINE_TRASH_CONFLICT",
  });
  expect(
    applyUserOfflineChange(collectionOf(db, "learner"), trash([settings.operationId]), now),
  ).toMatchObject({
    ok: true,
  });
  expect(snapshot().decks.find(({ id }) => id === "deck-a")?.trashedAt).not.toBeNull();
});

function renamePresetEdit(
  snapshot: CollectionSnapshot,
  presetId: string,
  name: string,
): PendingStudySettingsChange {
  const before = presetValues(snapshot, presetId);
  return offline(snapshot, {
    kind: "deck_preset_update",
    presetId,
    before,
    after: { ...before, name },
  });
}

// A checkpoint past the Instance's revision, as after the Instance was restored from an older backup.
function ahead(edit: PendingStudySettingsChange, seed: CollectionSnapshot) {
  return { ...edit, baseRevision: seed.cursor.revision + 5 };
}

function recover(
  db: ReturnType<typeof openDatabase>,
  seed: CollectionSnapshot,
  pending: readonly PendingStudySettingsChange[],
) {
  return data(
    reseedUserCollection(collectionOf(db, "learner"), origin, {
      collectionId: seed.cursor.collectionId,
      syncEpoch: seed.cursor.syncEpoch,
      pending,
    }),
  );
}

// An untracked command leaves a gap in the replica history, so pulling from the seed cursor reseeds.
function leaveReplicaHistoryGap(online: (command: DomainCommand) => void) {
  online({
    type: "filtered_deck.create",
    payload: {
      id: crypto.randomUUID(),
      name: "gap",
      filters: [{ search: "tag:gap-none", limit: 10, order: "order_added" }],
      reschedule: false,
    },
  });
}

test("reseed keeps a settings change replayable across a replica history gap", () => {
  const { db, defaultPresetId, snapshot, online } = setup();
  const seed = snapshot();
  const edit = renamePresetEdit(seed, defaultPresetId, "Exam prep");
  leaveReplicaHistoryGap(online);
  expect(
    data(
      getUserCollectionChanges(collectionOf(db, "learner"), seed.cursor, COLLECTION_PULL_VERSION),
    ).kind,
  ).toBe("reseed-required");

  const recovery = recover(db, seed, [edit]);

  expect(recovery.replayable).toEqual([edit.operationId]);
  expect(applyUserOfflineChange(collectionOf(db, "learner"), edit, now)).toMatchObject({
    ok: true,
  });
  expect(presetValues(snapshot(), defaultPresetId).name).toBe("Exam prep");
});

test("reseed does not replay a settings change whose checkpoint is ahead of the Instance", () => {
  const { db, defaultPresetId, snapshot } = setup();
  const seed = snapshot();
  const edit = ahead(renamePresetEdit(seed, defaultPresetId, "Exam prep"), seed);

  const recovery = recover(db, seed, [edit]);

  expect(recovery.replayable).toEqual([]);
});

test("after a cold restore a settings change is replayable and the Instance still rejects a real conflict", () => {
  const { db, defaultPresetId, snapshot, online } = setup();
  const seed = snapshot();
  const edit = renamePresetEdit(seed, defaultPresetId, "Exam prep");
  const aheadEdit = ahead(renamePresetEdit(seed, defaultPresetId, "Ahead"), seed);
  // Rotating the sync history is what a cold restore does to the Instance; the rest of the data stays.
  rotateInstanceSyncHistory(db);
  const before = presetValues(seed, defaultPresetId);
  online({
    type: "deck_preset.update",
    payload: { id: defaultPresetId, name: "Renamed elsewhere", config: before.config },
  });

  const recovery = recover(db, seed, [edit, aheadEdit]);

  expect(recovery).toMatchObject({ sameInstanceHistory: false, replayable: [edit.operationId] });
  const syncEpoch = recovery.snapshot.cursor.syncEpoch;
  if (!syncEpoch) throw new Error("No restored history");
  expect(
    applyUserOfflineChange(collectionOf(db, "learner"), { ...edit, syncEpoch }, now),
  ).toMatchObject({
    ok: false,
    code: "OFFLINE_SETTINGS_CONFLICT",
    // The checkpoint check raises the same code, so pin the value conflict by its message.
    error: expect.stringContaining("changed on the Instance"),
  });
});

test("an offline automatic time zone change syncs once with ratings queued before and after it", async () => {
  const fixture = setup({ timezone: "America/Los_Angeles" });
  const { db, snapshot, collectionId } = fixture;
  const cardBefore = await newCard(fixture);
  const cardAfter = await newCard(fixture);
  const seed = snapshot();
  // 2050-01-02T20:00:00Z: LA is 2050-01-02 12:00 (2050-01-02), Tokyo is 2050-01-03 05:00 (2050-01-03).
  const answeredBefore = Date.UTC(2050, 0, 2, 20);
  const answeredAfter = Date.UTC(2050, 0, 2, 20, 5);
  const ratingBefore = offlineRating(seed, cardBefore, answeredBefore);
  const autoChange = offline(seed, {
    kind: "collection_preferences",
    before: { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
    after: { timezone: "Asia/Tokyo", timezoneAutomatic: true, dayRolloverHour: 4 },
    automatic: true,
  });
  const onTokyo = { ...seed, collection: { ...seed.collection, timezone: "Asia/Tokyo" } };
  const ratingAfter = offlineRating(onTokyo, cardAfter, answeredAfter, [autoChange.operationId]);

  for (const pending of [ratingBefore, autoChange, ratingAfter]) {
    expect(
      applyUserOfflineChange(collectionOf(db, "learner"), pending, Date.UTC(2050, 0, 2, 20, 10)),
    ).toMatchObject({ ok: true });
  }
  // Retrying the same automatic change replays cleanly.
  expect(
    applyUserOfflineChange(collectionOf(db, "learner"), autoChange, Date.UTC(2050, 0, 2, 20, 11)),
  ).toMatchObject({ ok: true, receipt: { replayed: true } });

  expect(snapshot().collection).toMatchObject({ timezone: "Asia/Tokyo", timezoneAutomatic: true });
  expect(loadCardReviewHistory(db, collectionId, cardBefore)).toMatchObject([
    { studyDay: "2050-01-02" },
  ]);
  expect(loadCardReviewHistory(db, collectionId, cardAfter)).toMatchObject([
    { studyDay: "2050-01-03" },
  ]);
});

test("an offline automatic time zone change does not conflict with another device's automatic move or hold ratings", async () => {
  // Case 1: another device moved automatically to London; reconnecting device moved to Tokyo (ahead).
  const fixture = setup({ timezone: "America/Los_Angeles" });
  const { db, snapshot, collectionId, online } = fixture;
  const cardBefore = await newCard(fixture);
  const cardAfter = await newCard(fixture);
  const seed = snapshot();
  const at = Date.UTC(2050, 0, 2, 20);
  const ratingBefore = offlineRating(seed, cardBefore, at);
  const autoTokyo = offline(seed, {
    kind: "collection_preferences",
    before: { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
    after: { timezone: "Asia/Tokyo", timezoneAutomatic: true, dayRolloverHour: 4 },
    automatic: true,
  });
  const onTokyo = { ...seed, collection: { ...seed.collection, timezone: "Asia/Tokyo" } };
  const ratingAfter = offlineRating(onTokyo, cardAfter, at + 60_000, [autoTokyo.operationId]);

  online({
    type: "collection.update_preferences",
    payload: { timezone: "Europe/London", automaticUpdate: true },
  });

  for (const pending of [ratingBefore, autoTokyo, ratingAfter]) {
    expect(
      applyUserOfflineChange(collectionOf(db, "learner"), pending, at + 120_000),
    ).toMatchObject({ ok: true });
  }
  expect(snapshot().collection).toMatchObject({ timezone: "Asia/Tokyo", timezoneAutomatic: true });
  expect(loadCardReviewHistory(db, collectionId, cardBefore)).toMatchObject([
    { studyDay: "2050-01-02" },
  ]);
  expect(loadCardReviewHistory(db, collectionId, cardAfter)).toMatchObject([
    { studyDay: "2050-01-03" },
  ]);

  // Case 2: another device moved automatically to Auckland (ahead of London -> defer London without holding ratings).
  const aheadFixture = setup({ timezone: "America/Los_Angeles" });
  const aheadCardAfter = await newCard(aheadFixture);
  const aheadSeed = aheadFixture.snapshot();
  // 2050-01-02T16:00:00Z: Auckland (UTC+13) is 2050-01-03 05:00 (2050-01-03);
  // London (UTC+0) is 2050-01-02 16:00 (2050-01-02); LA (UTC-8) is 2050-01-02 08:00 (2050-01-02).
  const deferAt = Date.UTC(2050, 0, 2, 16);
  const autoLondon = offline(aheadSeed, {
    kind: "collection_preferences",
    before: { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
    after: { timezone: "Europe/London", timezoneAutomatic: true, dayRolloverHour: 4 },
    automatic: true,
  });
  const onLondon = {
    ...aheadSeed,
    collection: { ...aheadSeed.collection, timezone: "Europe/London" },
  };
  const londonRating = offlineRating(onLondon, aheadCardAfter, deferAt, [autoLondon.operationId]);

  executeCollectionCommand(
    aheadFixture.db,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      collectionId: aheadFixture.collectionId,
      operationId: crypto.randomUUID(),
      command: {
        type: "collection.update_preferences",
        payload: { timezone: "Pacific/Auckland", automaticUpdate: true },
      },
    },
    { actorUserId: "learner", now: deferAt },
  );

  for (const pending of [autoLondon, londonRating]) {
    expect(
      applyUserOfflineChange(collectionOf(aheadFixture.db, "learner"), pending, deferAt + 60_000),
    ).toMatchObject({ ok: true });
  }
  // Instance stays on Auckland (doesn't move Study Day backwards), while London rating keeps 2050-01-02.
  expect(aheadFixture.snapshot().collection).toMatchObject({
    timezone: "Pacific/Auckland",
    timezoneAutomatic: true,
  });
  expect(
    loadCardReviewHistory(aheadFixture.db, aheadFixture.collectionId, aheadCardAfter),
  ).toMatchObject([{ studyDay: "2050-01-02" }]);
});

test("an offline automatic time zone change does not overwrite a fixed time zone set elsewhere and still verifies dependent ratings", async () => {
  const fixture = setup({ timezone: "America/Los_Angeles" });
  const { db, snapshot, collectionId, online } = fixture;
  const cardAfter = await newCard(fixture);
  const seed = snapshot();
  const at = Date.UTC(2050, 0, 2, 20);
  const autoTokyo = offline(seed, {
    kind: "collection_preferences",
    before: { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
    after: { timezone: "Asia/Tokyo", timezoneAutomatic: true, dayRolloverHour: 4 },
    automatic: true,
  });
  const onTokyo = { ...seed, collection: { ...seed.collection, timezone: "Asia/Tokyo" } };
  const ratingAfter = offlineRating(onTokyo, cardAfter, at, [autoTokyo.operationId]);

  online({
    type: "collection.update_preferences",
    payload: { timezone: "Europe/Paris", timezoneAutomatic: false },
  });

  for (const pending of [autoTokyo, ratingAfter]) {
    expect(applyUserOfflineChange(collectionOf(db, "learner"), pending, at + 60_000)).toMatchObject(
      { ok: true },
    );
  }
  expect(snapshot().collection).toMatchObject({
    timezone: "Europe/Paris",
    timezoneAutomatic: false,
  });
  expect(loadCardReviewHistory(db, collectionId, cardAfter)).toMatchObject([
    { studyDay: "2050-01-03" },
  ]);
});

test("dependent ratings still verify when an offline automatic move settles as unchanged and another automatic move follows", async () => {
  const fixture = setup({ timezone: "America/Los_Angeles" });
  const { db, snapshot, collectionId } = fixture;
  const cardAfter = await newCard(fixture);
  const seed = snapshot();
  const at = Date.UTC(2050, 0, 2, 20);
  const autoTokyo = offline(seed, {
    kind: "collection_preferences",
    before: { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
    after: { timezone: "Asia/Tokyo", timezoneAutomatic: true, dayRolloverHour: 4 },
    automatic: true,
  });
  const onTokyo = { ...seed, collection: { ...seed.collection, timezone: "Asia/Tokyo" } };
  const ratingAfter = offlineRating(onTokyo, cardAfter, at, [autoTokyo.operationId]);

  // Another device already moved automatically to Tokyo, so autoTokyo settles as unchanged.
  executeCollectionCommand(
    db,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      collectionId,
      operationId: crypto.randomUUID(),
      command: {
        type: "collection.update_preferences",
        payload: { timezone: "Asia/Tokyo", automaticUpdate: true },
      },
    },
    { actorUserId: "learner", now: at },
  );
  expect(applyUserOfflineChange(collectionOf(db, "learner"), autoTokyo, at + 30_000)).toMatchObject(
    { ok: true },
  );

  // Before ratingAfter uploads, another device moves automatically ahead to Pacific/Kiritimati.
  executeCollectionCommand(
    db,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      collectionId,
      operationId: crypto.randomUUID(),
      command: {
        type: "collection.update_preferences",
        payload: { timezone: "Pacific/Kiritimati", automaticUpdate: true },
      },
    },
    { actorUserId: "learner", now: at + 45_000 },
  );

  expect(
    applyUserOfflineChange(collectionOf(db, "learner"), ratingAfter, at + 60_000),
  ).toMatchObject({ ok: true });
  expect(loadCardReviewHistory(db, collectionId, cardAfter)).toMatchObject([
    { studyDay: "2050-01-03" },
  ]);
});

test("switching offline from Automatic to Fixed on the displayed zone pins that zone even after another device auto-moved", () => {
  const { db, snapshot, collectionId } = setup({ timezone: "America/Los_Angeles" });
  const seed = snapshot();
  const at = Date.UTC(2050, 0, 2, 20);
  const pinLosAngeles = offline(seed, {
    kind: "collection_preferences",
    before: { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
    after: { timezone: "America/Los_Angeles", timezoneAutomatic: false, dayRolloverHour: 4 },
  });

  executeCollectionCommand(
    db,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      collectionId,
      operationId: crypto.randomUUID(),
      command: {
        type: "collection.update_preferences",
        payload: { timezone: "Asia/Tokyo", automaticUpdate: true },
      },
    },
    { actorUserId: "learner", now: at },
  );

  expect(
    applyUserOfflineChange(collectionOf(db, "learner"), pinLosAngeles, at + 60_000),
  ).toMatchObject({ ok: true });
  expect(snapshot().collection).toMatchObject({
    timezone: "America/Los_Angeles",
    timezoneAutomatic: false,
  });
});

test("an offline manual timezone edit behind a deferred automatic move still conflicts with an external User's fixed timezone", () => {
  const { db, snapshot, online } = setup({ timezone: "America/Los_Angeles" });
  const seed = snapshot();
  const at = Date.UTC(2050, 0, 2, 20);
  const autoTokyo = offline(seed, {
    kind: "collection_preferences",
    before: { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
    after: { timezone: "Asia/Tokyo", timezoneAutomatic: true, dayRolloverHour: 4 },
    automatic: true,
  });
  const setFixedBerlin = offline(
    seed,
    {
      kind: "collection_preferences",
      before: { timezone: "Asia/Tokyo", timezoneAutomatic: true, dayRolloverHour: 4 },
      after: { timezone: "Europe/Berlin", timezoneAutomatic: false, dayRolloverHour: 4 },
    },
    [autoTokyo.operationId],
  );

  // Another device explicitly pinned Fixed Europe/Paris before this device reconnected.
  online({
    type: "collection.update_preferences",
    payload: { timezone: "Europe/Paris", timezoneAutomatic: false },
  });

  // The automatic move settles cleanly without overwriting Europe/Paris.
  expect(applyUserOfflineChange(collectionOf(db, "learner"), autoTokyo, at)).toMatchObject({
    ok: true,
  });
  // The dependent manual edit MUST conflict instead of silently overwriting Fixed Europe/Paris.
  expect(
    applyUserOfflineChange(collectionOf(db, "learner"), setFixedBerlin, at + 60_000),
  ).toMatchObject({
    ok: false,
    code: "OFFLINE_SETTINGS_CONFLICT",
  });
  expect(snapshot().collection).toMatchObject({
    timezone: "Europe/Paris",
    timezoneAutomatic: false,
  });
});

test("pinning Fixed on an offline auto-moved zone succeeds without spurious conflict when another device auto-moved ahead", () => {
  const { db, snapshot, collectionId } = setup({ timezone: "America/Los_Angeles" });
  const seed = snapshot();
  // 2050-01-02T16:00:00Z: Auckland (UTC+13) is 2050-01-03 05:00 (2050-01-03);
  // London (UTC+0) is 2050-01-02 16:00 (2050-01-02); LA (UTC-8) is 2050-01-02 08:00 (2050-01-02).
  const at = Date.UTC(2050, 0, 2, 16);
  const autoLondon = offline(seed, {
    kind: "collection_preferences",
    before: { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
    after: { timezone: "Europe/London", timezoneAutomatic: true, dayRolloverHour: 4 },
    automatic: true,
  });
  const pinLondon = offline(
    seed,
    {
      kind: "collection_preferences",
      before: { timezone: "Europe/London", timezoneAutomatic: true, dayRolloverHour: 4 },
      after: { timezone: "Europe/London", timezoneAutomatic: false, dayRolloverHour: 4 },
    },
    [autoLondon.operationId],
  );

  executeCollectionCommand(
    db,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      collectionId,
      operationId: crypto.randomUUID(),
      command: {
        type: "collection.update_preferences",
        payload: { timezone: "Pacific/Auckland", automaticUpdate: true },
      },
    },
    { actorUserId: "learner", now: at },
  );

  expect(
    applyUserOfflineChange(collectionOf(db, "learner"), autoLondon, at + 30_000),
  ).toMatchObject({ ok: true });
  expect(applyUserOfflineChange(collectionOf(db, "learner"), pinLondon, at + 60_000)).toMatchObject(
    { ok: true },
  );
  expect(snapshot().collection).toMatchObject({
    timezone: "Europe/London",
    timezoneAutomatic: false,
  });
});

test("offline Fixed -> Automatic deferred on reconnect still verifies dependent ratings and follow-up edits", async () => {
  const fixture = setup({ timezone: "Asia/Tokyo" });
  const { db, snapshot, collectionId, online } = fixture;
  online({
    type: "collection.update_preferences",
    payload: { timezone: "Asia/Tokyo", timezoneAutomatic: false },
  });
  const card = await newCard(fixture);
  const seed = snapshot();
  // 2050-01-16T14:00:00Z: Tokyo is 23:00 Jan 16 (2050-01-16), LA is 06:00 Jan 16 (2050-01-16).
  const offlineAt = Date.UTC(2050, 0, 16, 14);
  // 2050-01-16T20:00:00Z: Tokyo is 05:00 Jan 17 (2050-01-17), LA is 12:00 Jan 16 (2050-01-16).
  const reconnectAt = Date.UTC(2050, 0, 16, 20);

  const enableAutoLa = offline(seed, {
    kind: "collection_preferences",
    before: { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 4 },
    after: { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
  });
  const onLa = {
    ...seed,
    collection: {
      ...seed.collection,
      timezone: "America/Los_Angeles",
      timezoneAutomatic: true,
    },
  };
  const rating = offlineRating(onLa, card, offlineAt, [enableAutoLa.operationId]);
  const followUpPin = offline(
    seed,
    {
      kind: "collection_preferences",
      before: { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
      after: { timezone: "Europe/Berlin", timezoneAutomatic: false, dayRolloverHour: 4 },
    },
    [enableAutoLa.operationId],
  );

  // On reconnect, Fixed -> Automatic waits instead of moving backwards from Jan 17 to Jan 16,
  // while recording automatic-deferred so dependent ratings and follow-up edits succeed.
  expect(
    applyUserOfflineChange(collectionOf(db, "learner"), enableAutoLa, reconnectAt),
  ).toMatchObject({ ok: true });
  expect(snapshot().collection).toMatchObject({
    timezone: "Asia/Tokyo",
    timezoneAutomatic: true,
  });

  expect(
    applyUserOfflineChange(collectionOf(db, "learner"), rating, reconnectAt + 10_000),
  ).toMatchObject({ ok: true });
  expect(loadCardReviewHistory(db, collectionId, card)).toMatchObject([{ studyDay: "2050-01-16" }]);

  expect(
    applyUserOfflineChange(collectionOf(db, "learner"), followUpPin, reconnectAt + 20_000),
  ).toMatchObject({ ok: true });
  expect(snapshot().collection).toMatchObject({
    timezone: "Europe/Berlin",
    timezoneAutomatic: false,
  });
});

test("offline Fixed -> Automatic still enforces monotonicity when another device already enabled Automatic", async () => {
  const fixture = setup({ timezone: "Asia/Tokyo" });
  const { db, snapshot, collectionId, online } = fixture;
  online({
    type: "collection.update_preferences",
    payload: { timezone: "Asia/Tokyo", timezoneAutomatic: false },
  });
  const card = await newCard(fixture);
  const seed = snapshot();
  const offlineAt = Date.UTC(2050, 0, 16, 14);
  const reconnectAt = Date.UTC(2050, 0, 16, 20);

  const enableAutoLa = offline(seed, {
    kind: "collection_preferences",
    before: { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 4 },
    after: { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
  });
  const onLa = {
    ...seed,
    collection: {
      ...seed.collection,
      timezone: "America/Los_Angeles",
      timezoneAutomatic: true,
    },
  };
  const rating = offlineRating(onLa, card, offlineAt, [enableAutoLa.operationId]);

  // Device B enables Automatic online in Tokyo before Device A reconnects.
  online({
    type: "collection.update_preferences",
    payload: { timezone: "Asia/Tokyo", timezoneAutomatic: true },
  });

  // Device A's switch to Automatic LA must still enforce monotonicity (staying on Tokyo Jan 17)
  // and verify its dependent rating stamped on LA Jan 16.
  expect(
    applyUserOfflineChange(collectionOf(db, "learner"), enableAutoLa, reconnectAt),
  ).toMatchObject({ ok: true });
  expect(snapshot().collection).toMatchObject({
    timezone: "Asia/Tokyo",
    timezoneAutomatic: true,
  });
  expect(
    applyUserOfflineChange(collectionOf(db, "learner"), rating, reconnectAt + 10_000),
  ).toMatchObject({ ok: true });
  expect(loadCardReviewHistory(db, collectionId, card)).toMatchObject([{ studyDay: "2050-01-16" }]);
});

test("offline Fixed -> Fixed timezone edit conflicts when another device enabled Automatic instead of dropping Fixed mode", () => {
  const { db, snapshot, online } = setup({ timezone: "Asia/Tokyo" });
  online({
    type: "collection.update_preferences",
    payload: { timezone: "Asia/Tokyo", timezoneAutomatic: false },
  });
  const seed = snapshot();
  const reconnectAt = Date.UTC(2050, 0, 16, 20);

  const editFixedLa = offline(seed, {
    kind: "collection_preferences",
    before: { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 4 },
    after: { timezone: "America/Los_Angeles", timezoneAutomatic: false, dayRolloverHour: 4 },
  });

  // Device B enables Automatic in Tokyo while Device A is offline.
  online({
    type: "collection.update_preferences",
    payload: { timezone: "Asia/Tokyo", timezoneAutomatic: true },
  });

  // Must conflict on timezoneAutomatic rather than writing LA onto an Automatic Collection.
  expect(
    applyUserOfflineChange(collectionOf(db, "learner"), editFixedLa, reconnectAt),
  ).toMatchObject({
    ok: false,
    status: 409,
    code: "OFFLINE_SETTINGS_CONFLICT",
    error: expect.stringContaining("timezoneAutomatic"),
  });
  expect(snapshot().collection).toMatchObject({
    timezone: "Asia/Tokyo",
    timezoneAutomatic: true,
  });

  // Reapplying after Sync Hub rebase ("Apply mine") pins Fixed Los Angeles cleanly.
  const currentSeed = snapshot();
  const rebased = offline(currentSeed, {
    kind: "collection_preferences",
    before: { timezone: "Asia/Tokyo", timezoneAutomatic: true, dayRolloverHour: 4 },
    after: { timezone: "America/Los_Angeles", timezoneAutomatic: false, dayRolloverHour: 4 },
  });
  expect(
    applyUserOfflineChange(collectionOf(db, "learner"), rebased, reconnectAt + 10_000),
  ).toMatchObject({ ok: true });
  expect(snapshot().collection).toMatchObject({
    timezone: "America/Los_Angeles",
    timezoneAutomatic: false,
  });
});

test("offline Fixed -> Automatic whose target already matched via automatic move still verifies ratings after a later automatic move", async () => {
  const fixture = setup({ timezone: "Asia/Tokyo" });
  const { db, snapshot, collectionId, online } = fixture;
  online({
    type: "collection.update_preferences",
    payload: { timezone: "Asia/Tokyo", timezoneAutomatic: false },
  });
  const card = await newCard(fixture);
  const seed = snapshot();
  // 2050-01-16T14:00:00Z: Tokyo (23:00) and LA (06:00) are both on Study Day 2050-01-16.
  const at = Date.UTC(2050, 0, 16, 14);

  const enableAutoLa = offline(seed, {
    kind: "collection_preferences",
    before: { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 4 },
    after: { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
  });
  const onLa = {
    ...seed,
    collection: {
      ...seed.collection,
      timezone: "America/Los_Angeles",
      timezoneAutomatic: true,
    },
  };
  const rating = offlineRating(onLa, card, at, [enableAutoLa.operationId]);

  // Another device enables Automatic and auto-moves Tokyo -> LA (same Study Day 2050-01-16).
  online({
    type: "collection.update_preferences",
    payload: { timezone: "Asia/Tokyo", timezoneAutomatic: true },
  });
  executeCollectionCommand(
    db,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      collectionId,
      operationId: crypto.randomUUID(),
      command: {
        type: "collection.update_preferences",
        payload: { timezone: "America/Los_Angeles", automaticUpdate: true },
      },
    },
    { actorUserId: "learner", now: at + 10_000 },
  );

  // Device A uploads enableAutoLa (settling on LA), then a third device auto-moves to Kiritimati.
  expect(
    applyUserOfflineChange(collectionOf(db, "learner"), enableAutoLa, at + 20_000),
  ).toMatchObject({ ok: true });
  executeCollectionCommand(
    db,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      collectionId,
      operationId: crypto.randomUUID(),
      command: {
        type: "collection.update_preferences",
        payload: { timezone: "Pacific/Kiritimati", automaticUpdate: true },
      },
    },
    { actorUserId: "learner", now: at + 30_000 },
  );

  expect(applyUserOfflineChange(collectionOf(db, "learner"), rating, at + 40_000)).toMatchObject({
    ok: true,
  });
  expect(loadCardReviewHistory(db, collectionId, card)).toMatchObject([{ studyDay: "2050-01-16" }]);
});

test("offline Fixed -> Automatic converging after a concurrent manual Fixed edit still verifies dependent ratings after a later automatic move", async () => {
  const fixture = setup({ timezone: "Asia/Tokyo" });
  const { db, snapshot, collectionId, online } = fixture;
  online({
    type: "collection.update_preferences",
    payload: { timezone: "Asia/Tokyo", timezoneAutomatic: false },
  });
  const card = await newCard(fixture);
  const seed = snapshot();
  // 2050-01-16T14:00:00Z: Tokyo (23:00) and LA (06:00) are both on Study Day 2050-01-16.
  const at = Date.UTC(2050, 0, 16, 14);

  const enableAutoLa = offline(seed, {
    kind: "collection_preferences",
    before: { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 4 },
    after: { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
  });
  const onLa = {
    ...seed,
    collection: {
      ...seed.collection,
      timezone: "America/Los_Angeles",
      timezoneAutomatic: true,
    },
  };
  const rating = offlineRating(onLa, card, at, [enableAutoLa.operationId]);

  // Another device manually sets Fixed Los Angeles (partial convergence: timezone matches, mode stays Fixed).
  executeCollectionCommand(
    db,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      collectionId,
      operationId: crypto.randomUUID(),
      command: {
        type: "collection.update_preferences",
        payload: { timezone: "America/Los_Angeles", timezoneAutomatic: false },
      },
    },
    { actorUserId: "learner", now: at + 10_000 },
  );

  // Device A uploads enableAutoLa (enabling Automatic), then a third device auto-moves to Kiritimati.
  expect(
    applyUserOfflineChange(collectionOf(db, "learner"), enableAutoLa, at + 20_000),
  ).toMatchObject({ ok: true });
  expect(snapshot().collection).toMatchObject({
    timezone: "America/Los_Angeles",
    timezoneAutomatic: true,
  });

  executeCollectionCommand(
    db,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      collectionId,
      operationId: crypto.randomUUID(),
      command: {
        type: "collection.update_preferences",
        payload: { timezone: "Pacific/Kiritimati", automaticUpdate: true },
      },
    },
    { actorUserId: "learner", now: at + 30_000 },
  );

  expect(applyUserOfflineChange(collectionOf(db, "learner"), rating, at + 40_000)).toMatchObject({
    ok: true,
  });
  expect(loadCardReviewHistory(db, collectionId, card)).toMatchObject([{ studyDay: "2050-01-16" }]);
});

test("offline Fixed -> Automatic fully converging after a concurrent manual Automatic edit still records automatic-deferred and verifies dependent ratings", async () => {
  const fixture = setup({ timezone: "Asia/Tokyo" });
  const { db, snapshot, collectionId, online } = fixture;
  online({
    type: "collection.update_preferences",
    payload: { timezone: "Asia/Tokyo", timezoneAutomatic: false },
  });
  const card = await newCard(fixture);
  const seed = snapshot();
  // 2050-01-16T14:00:00Z: Tokyo (23:00) and LA (06:00) are both on Study Day 2050-01-16.
  const at = Date.UTC(2050, 0, 16, 14);

  const enableAutoLa = offline(seed, {
    kind: "collection_preferences",
    before: { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 4 },
    after: { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
  });
  const onLa = {
    ...seed,
    collection: {
      ...seed.collection,
      timezone: "America/Los_Angeles",
      timezoneAutomatic: true,
    },
  };
  const rating = offlineRating(onLa, card, at, [enableAutoLa.operationId]);

  // Another device manually switches to Automatic Los Angeles (full convergence: zero column updates).
  executeCollectionCommand(
    db,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      collectionId,
      operationId: crypto.randomUUID(),
      command: {
        type: "collection.update_preferences",
        payload: { timezone: "America/Los_Angeles", timezoneAutomatic: true },
      },
    },
    { actorUserId: "learner", now: at + 10_000 },
  );
  expect(snapshot().collection).toMatchObject({
    timezone: "America/Los_Angeles",
    timezoneAutomatic: true,
  });

  // Device A uploads enableAutoLa (no column writes, still records automatic-deferred).
  expect(
    applyUserOfflineChange(collectionOf(db, "learner"), enableAutoLa, at + 20_000),
  ).toMatchObject({ ok: true });
  const receipt = db.sqlite
    .query<{ json: string | null }, [string, string]>(
      "SELECT replica_changes_json AS json FROM command_receipts WHERE collection_id = ? AND operation_id = ?",
    )
    .get(collectionId, enableAutoLa.operationId);
  expect(receipt?.json ? JSON.parse(receipt.json) : null).toMatchObject({
    collection: false,
    timezoneChange: {
      by: "automatic-deferred",
      from: "Asia/Tokyo",
      timezone: "America/Los_Angeles",
    },
  });

  // A third device then auto-moves to Kiritimati before Device A's dependent rating uploads.
  executeCollectionCommand(
    db,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      collectionId,
      operationId: crypto.randomUUID(),
      command: {
        type: "collection.update_preferences",
        payload: { timezone: "Pacific/Kiritimati", automaticUpdate: true },
      },
    },
    { actorUserId: "learner", now: at + 30_000 },
  );

  expect(applyUserOfflineChange(collectionOf(db, "learner"), rating, at + 40_000)).toMatchObject({
    ok: true,
  });
  expect(loadCardReviewHistory(db, collectionId, card)).toMatchObject([{ studyDay: "2050-01-16" }]);
});

test("a subsequent manual User timezone edit after convergent Fixed -> Automatic still causes the dependent rating to conflict", async () => {
  const fixture = setup({ timezone: "Asia/Tokyo" });
  const { db, snapshot, collectionId, online } = fixture;
  online({
    type: "collection.update_preferences",
    payload: { timezone: "Asia/Tokyo", timezoneAutomatic: false },
  });
  const card = await newCard(fixture);
  const seed = snapshot();
  const at = Date.UTC(2050, 0, 16, 14);

  const enableAutoLa = offline(seed, {
    kind: "collection_preferences",
    before: { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 4 },
    after: { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
  });
  const onLa = {
    ...seed,
    collection: {
      ...seed.collection,
      timezone: "America/Los_Angeles",
      timezoneAutomatic: true,
    },
  };
  const rating = offlineRating(onLa, card, at, [enableAutoLa.operationId]);

  // Device B manually sets Fixed Los Angeles before Device A uploads enableAutoLa.
  executeCollectionCommand(
    db,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      collectionId,
      operationId: crypto.randomUUID(),
      command: {
        type: "collection.update_preferences",
        payload: { timezone: "America/Los_Angeles", timezoneAutomatic: false },
      },
    },
    { actorUserId: "learner", now: at + 10_000 },
  );
  expect(
    applyUserOfflineChange(collectionOf(db, "learner"), enableAutoLa, at + 20_000),
  ).toMatchObject({ ok: true });

  // After enableAutoLa settles, another User manually changes the timezone.
  executeCollectionCommand(
    db,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      collectionId,
      operationId: crypto.randomUUID(),
      command: {
        type: "collection.update_preferences",
        payload: { timezone: "Europe/Berlin", timezoneAutomatic: false },
      },
    },
    { actorUserId: "learner", now: at + 30_000 },
  );

  expect(applyUserOfflineChange(collectionOf(db, "learner"), rating, at + 40_000)).toMatchObject({
    ok: false,
    status: 409,
    code: "OFFLINE_REVIEW_CONFLICT",
  });
  expect(loadCardReviewHistory(db, collectionId, card)).toEqual([]);
});
