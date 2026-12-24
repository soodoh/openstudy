import { afterEach, expect, test } from "bun:test";
import {
  ensureUserCollectionSeeded,
  loadCardReviewHistory,
  migrateDatabase,
  openDatabase,
  user,
} from "@openstudy/db";
import { DEFAULT_DECK_PRESET_CONFIG, OFFLINE_NOTE_EDIT_HEADER } from "@openstudy/domain";
import {
  memoryReplica,
  memoryReplicaHost,
  seedReadyReplica,
  TEST_ORIGIN,
  TEST_USER_ID,
} from "../offline/memory-replica";
import { planNoteChange, planRating } from "../offline/pending-plans";
import { createPendingQueue } from "../offline/pending-queue";
import { readOfflineStudy, studyCardCheckpoint } from "../offline/study-state";
import { createSyncLoop } from "../offline/sync-loop";
import { createCollectionNote } from "./collection-service";
import { getUserCollectionSnapshot, reseedUserCollection } from "./collection-snapshot-service";
import { applyUserOfflineChange, getUserCollectionChanges } from "./collection-sync-service";
import { updateCollectionDeckPreset } from "./deck-preset-service";
import { collectionOf, createTempDirTracker } from "./test-helpers";

// The device's queue and sync loop against the real Instance services: a session of many more
// ratings than the 50 that devices and Instances up to 0.3.13 allowed.

const CARDS = 120;
const answerTime = Date.UTC(2050, 0, 1, 12);
const reconnectedAt = answerTime + 3_600_000;
const dirs = createTempDirTracker("openstudy-long-session-");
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
      id: TEST_USER_ID,
      name: "Learner",
      email: "learner@example.test",
      createdAt: now,
      updatedAt: now,
    })
    .run();
  const { defaultDeckId, defaultPresetId } = ensureUserCollectionSeeded(db, TEST_USER_ID, {
    timezone: "UTC",
    dayRolloverHour: 4,
  });
  const collection = () => collectionOf(db, TEST_USER_ID);
  const snapshot = () => data(getUserCollectionSnapshot(collection(), TEST_ORIGIN));
  data(
    updateCollectionDeckPreset(collection(), {
      presetId: defaultPresetId,
      config: { ...DEFAULT_DECK_PRESET_CONFIG, newPerDay: 200 },
    }),
  );
  const basic = snapshot().noteTypes.find(({ builtInKind }) => builtInKind === "basic");
  if (!basic) throw new Error("No Basic Note Type");
  for (let number = 1; number <= CARDS; number++) {
    data(
      await createCollectionNote(collection(), {
        deckId: defaultDeckId,
        noteTypeId: basic.id,
        fields: { Front: `Question ${number}`, Back: "Answer" },
        tags: [],
      }),
    );
  }
  return { db, deckId: defaultDeckId, collection, snapshot };
}

test.each([
  ["this Instance", Number.POSITIVE_INFINITY],
  ["an older Instance that recovers at most 50 Pending Changes at once", 50],
])(
  "a long offline session syncs each rating exactly once with %s",
  async (_name, reseedLimit) => {
    const { db, deckId, collection, snapshot } = await setup();
    const downloaded = snapshot();
    const host = memoryReplicaHost();
    const replica = memoryReplica(host);
    const { generation } = await seedReadyReplica(host, downloaded);
    const device = async () => {
      const view = await replica.readReplica();
      if (!view) throw new Error("Expected a ready replica");
      return view;
    };

    // Offline: rate every Card, then edit a Note.
    let now = answerTime;
    const queue = createPendingQueue({
      access: replica.access,
      now: () => now,
      requestSync: () => {},
    });
    for (let count = 0; count < CARDS; count++) {
      now += 5_000;
      const study = readOfflineStudy(await device(), deckId, now, false);
      if (!study?.studyCard) throw new Error(`No Card to study after ${count} ratings`);
      const planner = planRating({
        deckId,
        studyCardCheckpoint: studyCardCheckpoint(study.studyCard),
        reviewedAt: now,
        durationMs: 900,
        rating: 4,
        studyEarly: false,
      });
      expect(await queue.enqueue({ generation }, planner)).toMatchObject({ status: "saved" });
    }
    const [edited] = downloaded.notes;
    if (!edited) throw new Error("No Note");
    const change = { kind: "field", fieldName: "Back", before: "Answer", value: "Edited" } as const;
    expect(await queue.enqueue({ generation }, planNoteChange(edited.id, change))).toMatchObject({
      status: "saved",
    });
    expect((await device()).sync.pending).toHaveLength(CARDS + 1);

    // Reconnect. The answer to the 30th upload is lost, so the next pass recovers by receipt.
    const uploads: string[] = [];
    const reseeds: number[] = [];
    const loop = createSyncLoop({
      replica,
      checkSession: async () => "active",
      withSyncLock: (run) => run(),
      pullTransport: {
        pull: async (query) => {
          const cursor = {
            collectionId: query.get("collectionId") ?? "",
            revision: Number(query.get("revision")),
            syncEpoch: query.get("syncEpoch") ?? undefined,
          };
          const version = Number(query.get("version"));
          return Response.json(data(getUserCollectionChanges(collection(), cursor, version)));
        },
        postSnapshot: async (_userId, body) => {
          const { pending } = body as { readonly pending: readonly unknown[] };
          reseeds.push(pending.length);
          if (pending.length > reseedLimit) return Response.json({}, { status: 400 });
          return Response.json(data(reseedUserCollection(collection(), TEST_ORIGIN, body)), {
            headers: { [OFFLINE_NOTE_EDIT_HEADER]: "1" },
          });
        },
      },
      uploadTransport: {
        postChange: async (_userId, payload) => {
          const result = applyUserOfflineChange(collection(), payload, reconnectedAt);
          uploads.push(payload.operationId);
          if (uploads.length === 30) throw new TypeError("Failed to fetch");
          return result.ok
            ? Response.json({ receipt: result.receipt })
            : Response.json(result, { status: result.status });
        },
        postMedia: () => Promise.reject(new Error("No Media Assets in this session.")),
      },
    });
    expect(await loop.sync(TEST_USER_ID)).toBe(false);
    expect(await loop.sync(TEST_USER_ID)).toBe(true);
    // 29 were verified and one answer was lost, so 92 were submitted for recovery.
    expect(reseeds).toEqual(reseedLimit === 50 ? [92, 50, 42] : [92]);

    const { sync, snapshot: synced } = await device();
    expect(sync.pending).toEqual([]);
    expect(uploads).toHaveLength(CARDS + 1);
    expect(new Set(uploads).size).toBe(CARDS + 1);
    const instance = snapshot();
    expect(synced.cursor).toEqual(instance.cursor);
    expect(instance.notes.find(({ id }) => id === edited.id)?.fields.Back).toBe("Edited");
    for (const { id } of instance.cards)
      expect(loadCardReviewHistory(db, instance.collection.id, id)).toMatchObject([
        { rating: 4, undoneAt: null },
      ]);
  },
  60_000,
);
