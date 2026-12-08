import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import {
  ensureUserCollectionSeeded,
  migrateDatabase,
  type OpenStudyDatabase,
  openDatabase,
  resolveMediaAssetFilePath,
  runScheduledUnusedMediaCleanup,
  user,
} from "@openstudy/db";
import {
  COLLECTION_PULL_VERSION,
  type CollectionCursor,
  OFFLINE_MEDIA_UPLOAD_VERSION,
  OFFLINE_NOTE_AUTHOR_VERSION,
  type PendingMediaUpload,
  type PendingNoteAuthoring,
} from "@openstudy/domain";
import { getUserCollectionSnapshot, reseedUserCollection } from "./collection-snapshot-service";
import { applyUserOfflineChange, getUserCollectionChanges } from "./collection-sync-service";
import { loadInstanceConfig } from "./config";
import { mediaSigning, uploadOfflineMediaAsset } from "./media-service";
import { collectionOf, createTempDirTracker, createValidLocalEnv } from "./test-helpers";

const LEARNER = { userId: "learner", sessionId: "learner-session" };

const origin = "https://openstudy.test";
const tempTracker = createTempDirTracker("openstudy-offline-media-");
const openDbs: OpenStudyDatabase[] = [];

afterEach(() => {
  while (openDbs.length > 0) openDbs.pop()?.close();
  tempTracker.cleanup();
});

function setup() {
  const env = createValidLocalEnv(tempTracker.create(), { OPENSTUDY_MAX_UPLOAD_BYTES: "2048" });
  const config = loadInstanceConfig(env);
  const database = openDatabase({ dataDir: config.dataDir });
  openDbs.push(database);
  migrateDatabase(database);
  const now = new Date();
  database.db
    .insert(user)
    .values({
      id: "learner",
      name: "Learner",
      email: "learner@example.test",
      emailVerified: true,
      role: "user",
      disabledAt: null,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  ensureUserCollectionSeeded(database, "learner");
  const snapshot = getUserCollectionSnapshot(collectionOf(database, "learner"), origin);
  if (!snapshot.ok) throw new Error(snapshot.error);
  return { config, database, cursor: snapshot.data.cursor };
}

const bytes = new TextEncoder().encode("offline media bytes");

function pendingUpload(
  cursor: CollectionCursor,
  content: Uint8Array = bytes,
  operationId = "attach-operation",
): PendingMediaUpload {
  if (!cursor.syncEpoch) throw new Error("Missing sync epoch");
  return {
    version: OFFLINE_MEDIA_UPLOAD_VERSION,
    operationId,
    collectionId: cursor.collectionId,
    baseRevision: cursor.revision,
    syncEpoch: cursor.syncEpoch,
    command: {
      type: "media_asset.create",
      payload: {
        id: "offline-asset",
        originalFilename: "diagram.png",
        mimeType: "image/png",
        byteSize: content.byteLength,
        sha256: createHash("sha256").update(content).digest("hex"),
        isStaticTemplateAsset: false,
      },
    },
  };
}

test("an offline upload publishes the declared Media Asset once and replays a lost acknowledgement", async () => {
  const { config, database, cursor } = setup();
  const change = pendingUpload(cursor);

  const first = await uploadOfflineMediaAsset(
    collectionOf(database, LEARNER.userId),
    config.limits,
    mediaSigning(config, LEARNER),
    change,
    bytes,
  );
  expect(first).toMatchObject({
    ok: true,
    status: 201,
    receipt: {
      operationId: "attach-operation",
      commandType: "media_asset.create",
      replayed: false,
    },
    data: { mediaAsset: { id: "offline-asset", sha256: change.command.payload.sha256 } },
  });

  // The acknowledgement was lost: the device retries the same immutable upload.
  const retry = await uploadOfflineMediaAsset(
    collectionOf(database, LEARNER.userId),
    config.limits,
    mediaSigning(config, LEARNER),
    change,
    bytes,
  );
  expect(retry).toMatchObject({
    ok: true,
    status: 200,
    receipt: { operationId: "attach-operation", replayed: true },
    data: { mediaAsset: { id: "offline-asset" } },
  });

  const pull = getUserCollectionChanges(
    collectionOf(database, "learner"),
    cursor,
    COLLECTION_PULL_VERSION,
  );
  if (!pull.ok || pull.data.kind !== "changes") throw new Error("Expected incremental pull");
  expect(pull.data.mediaAssets.upserts.map(({ id }) => id)).toEqual(["offline-asset"]);
  expect(pull.data.cursor.revision).toBe(cursor.revision + 1);
  const stored = resolveMediaAssetFilePath(
    database.paths.mediaDir,
    cursor.collectionId,
    "offline-asset",
  );
  expect(readFileSync(stored)).toEqual(Buffer.from(bytes));
});

test("snapshots and recovery tell the offline editor the Instance's maximum upload size", () => {
  const { config, database, cursor } = setup();
  const limit = config.limits.maxUploadBytes;
  expect(getUserCollectionSnapshot(collectionOf(database, "learner"), origin, limit)).toMatchObject(
    {
      ok: true,
      data: { mediaUploadLimitBytes: 2048 },
    },
  );
  expect(
    reseedUserCollection(
      collectionOf(database, "learner"),
      origin,
      { collectionId: cursor.collectionId, syncEpoch: cursor.syncEpoch, pending: [] },
      limit,
    ),
  ).toMatchObject({ ok: true, data: { snapshot: { mediaUploadLimitBytes: 2048 } } });
});

test("bytes that differ from the attached file are rejected without publishing anything", async () => {
  const { config, database, cursor } = setup();
  const change = pendingUpload(cursor);
  const corrupted = new TextEncoder().encode("offline media bytez");

  expect(
    await uploadOfflineMediaAsset(
      collectionOf(database, LEARNER.userId),
      config.limits,
      mediaSigning(config, LEARNER),
      change,
      corrupted,
    ),
  ).toMatchObject({ ok: false, status: 422 });
  const pull = getUserCollectionChanges(
    collectionOf(database, "learner"),
    cursor,
    COLLECTION_PULL_VERSION,
  );
  if (!pull.ok || pull.data.kind !== "changes") throw new Error("Expected incremental pull");
  expect(pull.data.cursor.revision).toBe(cursor.revision);
  expect(
    existsSync(
      resolveMediaAssetFilePath(database.paths.mediaDir, cursor.collectionId, "offline-asset"),
    ),
  ).toBe(false);

  // The intact file can still be uploaded under the same operation.
  expect(
    await uploadOfflineMediaAsset(
      collectionOf(database, LEARNER.userId),
      config.limits,
      mediaSigning(config, LEARNER),
      change,
      bytes,
    ),
  ).toMatchObject({
    ok: true,
    status: 201,
  });
});

function noteReferencingUpload(
  database: OpenStudyDatabase,
  cursor: CollectionCursor,
  dependsOn: readonly string[],
): PendingNoteAuthoring {
  const snapshot = getUserCollectionSnapshot(collectionOf(database, "learner"), origin);
  if (!snapshot.ok || !cursor.syncEpoch) throw new Error("Missing snapshot");
  const type = snapshot.data.noteTypes.find(({ builtInKind }) => builtInKind === "basic");
  const deck = snapshot.data.decks.find(({ isDefault }) => isDefault);
  const template = type?.cardTemplates[0];
  if (!type || !deck || !template) throw new Error("Missing Basic Note Type");
  return {
    version: OFFLINE_NOTE_AUTHOR_VERSION,
    operationId: "note-with-media",
    collectionId: cursor.collectionId,
    baseRevision: cursor.revision,
    syncEpoch: cursor.syncEpoch,
    command: {
      type: "note.offline_author",
      payload: {
        id: "note-with-media",
        noteTypeId: type.id,
        noteTypeName: type.name,
        noteTypeUpdatedAt: type.updatedAt,
        intent: { kind: "create", deckId: deck.id },
        fields: { Front: '<img src="openstudy-media://offline-asset">', Back: "Answer" },
        tags: [],
        dependsOn,
        cards: [{ id: "card-with-media", generationKey: template.id, deckId: deck.id }],
        transitions: [],
      },
    },
  };
}

test("a new Note referencing the new Media Asset is accepted only after the upload is verified", async () => {
  const { config, database, cursor } = setup();
  const upload = pendingUpload(cursor);

  expect(
    applyUserOfflineChange(
      collectionOf(database, "learner"),
      noteReferencingUpload(database, cursor, [upload.operationId]),
    ),
  ).toMatchObject({ ok: false, code: "OFFLINE_DEPENDENCY_UNVERIFIED" });

  expect(
    await uploadOfflineMediaAsset(
      collectionOf(database, LEARNER.userId),
      config.limits,
      mediaSigning(config, LEARNER),
      upload,
      bytes,
    ),
  ).toMatchObject({
    ok: true,
  });
  expect(
    applyUserOfflineChange(
      collectionOf(database, "learner"),
      noteReferencingUpload(database, cursor, [upload.operationId]),
    ),
  ).toMatchObject({ ok: true });
  const snapshot = getUserCollectionSnapshot(collectionOf(database, "learner"), origin);
  if (!snapshot.ok) throw new Error(snapshot.error);
  expect(snapshot.data.notes.find(({ id }) => id === "note-with-media")?.fields.Front).toBe(
    '<img src="openstudy-media://offline-asset">',
  );
});

test("a Note change held past unused-media cleanup is refused until its collected upload is sent again", async () => {
  const { config, database, cursor } = setup();
  const upload = pendingUpload(cursor);
  expect(
    await uploadOfflineMediaAsset(
      collectionOf(database, LEARNER.userId),
      config.limits,
      mediaSigning(config, LEARNER),
      upload,
      bytes,
    ),
  ).toMatchObject({
    ok: true,
  });
  // The dependent Note change was held for longer than the upload grace window.
  const cleanup = runScheduledUnusedMediaCleanup(database, {
    collectionId: cursor.collectionId,
    force: true,
    now: Date.now() + 7 * 24 * 60 * 60 * 1000,
  });
  expect(cleanup.deletedAssetIds).toEqual(["offline-asset"]);

  // The verified receipt alone must not release a Note that would reference a missing file.
  expect(
    applyUserOfflineChange(
      collectionOf(database, "learner"),
      noteReferencingUpload(database, cursor, [upload.operationId]),
    ),
  ).toMatchObject({ ok: false, code: "OFFLINE_DEPENDENCY_UNVERIFIED" });
  let snapshot = getUserCollectionSnapshot(collectionOf(database, "learner"), origin);
  if (!snapshot.ok) throw new Error(snapshot.error);
  expect(snapshot.data.notes.some(({ id }) => id === "note-with-media")).toBe(false);

  // The device still has the bytes and uploads them again under a new operation.
  const again = pendingUpload(cursor, bytes, "attach-again");
  expect(
    await uploadOfflineMediaAsset(
      collectionOf(database, LEARNER.userId),
      config.limits,
      mediaSigning(config, LEARNER),
      again,
      bytes,
    ),
  ).toMatchObject({
    ok: true,
    status: 201,
  });
  expect(
    applyUserOfflineChange(
      collectionOf(database, "learner"),
      noteReferencingUpload(database, cursor, [again.operationId]),
    ),
  ).toMatchObject({ ok: true });
  snapshot = getUserCollectionSnapshot(collectionOf(database, "learner"), origin);
  if (!snapshot.ok) throw new Error(snapshot.error);
  expect(snapshot.data.mediaAssets.map(({ id }) => id)).toContain("offline-asset");
});

test("recovery replays an unsent upload and verifies one whose acknowledgement was lost", async () => {
  const { config, database, cursor } = setup();
  const upload = pendingUpload(cursor);
  const recover = () => {
    const result = reseedUserCollection(collectionOf(database, "learner"), origin, {
      collectionId: cursor.collectionId,
      syncEpoch: cursor.syncEpoch,
      pending: [upload],
    });
    if (!result.ok) throw new Error(result.error);
    return result.data;
  };

  expect(recover()).toMatchObject({ verified: [], replayable: ["attach-operation"] });
  await uploadOfflineMediaAsset(
    collectionOf(database, LEARNER.userId),
    config.limits,
    mediaSigning(config, LEARNER),
    upload,
    bytes,
  );
  const recovered = recover();
  expect(recovered.replayable).toEqual([]);
  expect(recovered.verified).toMatchObject([
    { operationId: "attach-operation", commandType: "media_asset.create" },
  ]);
  expect(recovered.snapshot.mediaAssets.map(({ id }) => id)).toContain("offline-asset");
});

test("the JSON sync endpoint cannot publish an upload without its bytes", () => {
  const { database, cursor } = setup();
  expect(
    applyUserOfflineChange(collectionOf(database, "learner"), pendingUpload(cursor)),
  ).toMatchObject({
    ok: false,
    status: 400,
    code: "INVALID_COMMAND",
  });
});
