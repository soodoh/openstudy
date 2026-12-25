import { beforeEach, describe, expect, test } from "bun:test";
import {
  type CollectionPull,
  type CollectionSnapshot,
  DEFAULT_DECK_PRESET_CONFIG,
  MAX_PENDING_CHANGE_DEPENDENCIES,
  MAX_PENDING_CHANGES,
  type MediaAsset,
  OFFLINE_MEDIA_UPLOAD_VERSION,
  OFFLINE_NOTE_AUTHOR_VERSION,
  OFFLINE_NOTE_CHANGE_VERSION,
  OFFLINE_RATING_VERSION,
  OFFLINE_TRASH_VERSION,
} from "@openstudy/domain";
import { getStudyDay } from "@openstudy/scheduler";
import type { LocalMediaAsset } from "./local-media-assets";
import { type MemoryReplicaHost, memoryReplicaHost, seedReadyReplica } from "./memory-replica";
import { card, fixtureSnapshot, note, PENDING_FIXTURES, receiptFor } from "./pending-fixtures";
import {
  planAutomaticTimezone,
  planDeckChange,
  planNoteAuthoring,
  planNoteChange,
  planRating,
  planReviewUndo,
  planStudySettings,
  planTrashChanges,
} from "./pending-plans";
import {
  createPendingQueue,
  type PendingPlanner,
  type PendingQueue,
  unavailableMessage,
} from "./pending-queue";
import { createReplicaAccess, type OfflineReplicaView } from "./replica-access";
import { createReplicaLifecycle } from "./replica-lifecycle";
import { readOfflineStudy, studyCardCheckpoint } from "./study-state";
import type { OfflinePendingChange, OfflineSyncLedger } from "./sync-ledger";

const NOW = Date.UTC(2050, 0, 1, 12);
const userId = fixtureSnapshot.collection.userId;
const ledgerKey = [userId, "pending-note-edit"];
const snapshot = {
  ...fixtureSnapshot,
  studyUsage: { studyDay: getStudyDay(NOW, fixtureSnapshot.collection), byCardId: {} },
} satisfies CollectionSnapshot;
const empty: OfflineSyncLedger = { pending: [], verified: [] };
type CollectionPullChanges = Extract<CollectionPull, { kind: "changes" }>;
const noRows = { upserts: [], deletedIds: [] };
const emptyPull = {
  kind: "changes",
  updatedAt: 2,
  studyUsage: snapshot.studyUsage,
  notes: noRows,
  cards: noRows,
  tags: noRows,
  decks: noRows,
  deckPresets: noRows,
} as const;
const quota = () => new DOMException("Storage is full.", "QuotaExceededError");
const fieldChange = {
  kind: "field",
  fieldName: "Back",
  before: "Instance answer",
  value: "Mine",
} as const;

let host: MemoryReplicaHost;
let queue: PendingQueue;
let synced: string[];
let generation: string;

async function seed(
  ledger: OfflineSyncLedger = empty,
  options: Parameters<typeof seedReadyReplica>[3] & { readonly snapshot?: CollectionSnapshot } = {},
) {
  host = memoryReplicaHost();
  synced = [];
  queue = createPendingQueue({
    access: createReplicaAccess(host),
    now: () => NOW,
    requestSync: (user) => synced.push(user),
  });
  ({ generation } = await seedReadyReplica(host, options.snapshot ?? snapshot, ledger, options));
}

const saved = () => host.memory.peek(ledgerKey) as OfflineSyncLedger;
const checkpoint = () => ({ generation, cursor: snapshot.cursor });

/** A view of the seeded replica, as the UI holds it. */
async function view(): Promise<OfflineReplicaView> {
  const current = await createReplicaAccess(host).ready("readonly", (_store, view) => view);
  if (!current) throw new Error("Expected a ready replica");
  return current;
}

async function ratingPlanner() {
  const study = readOfflineStudy(await view(), card.deckId, NOW, false);
  if (!study?.studyCard) throw new Error("Expected a Card to study");
  return planRating({
    deckId: card.deckId,
    studyCardCheckpoint: studyCardCheckpoint(study.studyCard),
    reviewedAt: NOW,
    durationMs: 900,
    rating: 3,
    studyEarly: false,
  });
}

function asset(id: string): LocalMediaAsset {
  return {
    id,
    blob: new Blob(["png"], { type: "image/png" }),
    originalFilename: `${id}.png`,
    mimeType: "image/png",
    byteSize: 3,
    sha256: "c".repeat(64),
  };
}

/** A new Note in the default Deck that shows `assets`, attached in the editor. */
function authoring(...assets: string[]) {
  return planNoteAuthoring(
    {
      noteTypeId: "basic",
      deckId: "deck",
      fields: {
        Front: `New${assets.map((id) => `<img src="openstudy-media://${id}">`).join("")}`,
        Back: "Answer",
      },
      tags: [],
      confirmOrphanCards: false,
    },
    new Map(assets.map((id) => [id, asset(id)])),
  );
}

/** Changes the device cannot upload yet, to fill the queue. */
function heldChanges(count: number): OfflinePendingChange[] {
  const { edit } = PENDING_FIXTURES[OFFLINE_TRASH_VERSION];
  return Array.from({ length: count }, (_, index) => ({
    id: `held-${index}`,
    edit: { ...edit, operationId: `held-${index}` },
    requires: [],
    releasesDependents: true,
    problem: { kind: "held", message: "Held for this test." },
  }));
}

beforeEach(() => seed());

describe("staleness", () => {
  test("a different generation or cursor is stale, writes nothing and tells no one", async () => {
    for (const expected of [
      { generation: "other" },
      { generation, cursor: { ...snapshot.cursor, revision: snapshot.cursor.revision + 1 } },
    ]) {
      expect(await queue.enqueue(expected, planNoteChange(note.id, fieldChange))).toEqual({
        status: "stale",
      });
    }
    expect(saved()).toEqual(empty);
    expect(host.notified.replica).toBe(0);
    expect(synced).toEqual([]);
  });

  test.each([
    [
      "a field changed since the editor opened",
      planNoteChange(note.id, { ...fieldChange, before: "Old" }),
    ],
    ["a removed Tag is gone", planNoteChange(note.id, { kind: "tags", add: [], remove: ["gone"] })],
    [
      "a Trash change would do nothing",
      planTrashChanges([{ kind: "restore_card", id: card.id, targetDeckId: null }]),
    ],
  ])("%s", async (_name, planner) => {
    expect(await queue.enqueue(checkpoint(), planner)).toEqual({ status: "stale" });
    expect(saved()).toEqual(empty);
  });

  test("a rating of a Card the queue no longer shows is stale", async () => {
    const planner = planRating({
      deckId: card.deckId,
      studyCardCheckpoint: "another Card",
      reviewedAt: NOW,
      durationMs: 900,
      rating: 3,
      studyEarly: false,
    });
    expect(await queue.enqueue({ generation }, planner)).toEqual({ status: "stale" });
  });

  test("a rating that would depend on a skipped change is stale", async () => {
    const planner = await ratingPlanner();
    // A rating already queued for the Card that no longer matches its state is skipped.
    const rating = PENDING_FIXTURES[OFFLINE_RATING_VERSION];
    const skipped: OfflinePendingChange = {
      ...rating,
      edit: {
        ...rating.edit,
        command: {
          ...rating.edit.command,
          payload: { ...rating.edit.command.payload, before: "changed since" },
        },
      },
    };
    await seed({ pending: [skipped], verified: [] });
    expect(await queue.enqueue({ generation }, planner)).toEqual({ status: "stale" });
  });

  test("a Note editor whose Note changed in another tab is stale", async () => {
    await seed({ pending: [PENDING_FIXTURES[OFFLINE_NOTE_CHANGE_VERSION]], verified: [] });
    const input = {
      noteId: note.id,
      noteTypeId: "basic",
      deckId: "deck",
      fields: { Front: "Question", Back: "Edited" },
      tags: [],
      confirmOrphanCards: false,
    };
    const opened = { edit: JSON.stringify([]), convert: JSON.stringify([]) };
    expect(await queue.enqueue(checkpoint(), planNoteAuthoring(input, new Map(), opened))).toEqual({
      status: "stale",
    });
  });
});

describe("atomicity", () => {
  test("authoring commits the bytes, their uploads and the Note change that requires them", async () => {
    const result = await queue.enqueue(checkpoint(), authoring("first", "second"));
    expect(result).toMatchObject({ status: "saved", result: { status: "saved", cardCount: 1 } });
    const { pending } = saved();
    expect(pending.map(({ edit }) => edit.version)).toEqual([
      OFFLINE_MEDIA_UPLOAD_VERSION,
      OFFLINE_MEDIA_UPLOAD_VERSION,
      OFFLINE_NOTE_AUTHOR_VERSION,
    ]);
    expect(pending[2]?.requires).toEqual(pending.slice(0, 2).map(({ id }) => id));
    for (const id of ["first", "second"]) {
      expect(host.memory.peek([userId, "pending-media", id])).toBeInstanceOf(Blob);
    }
    expect(host.memory.commits).toBe(2);
  });

  test("a failed commit keeps no bytes and leaves the ledger unchanged", async () => {
    host.memory.failNextCommit(new Error("disk failure"));
    await expect(queue.enqueue(checkpoint(), authoring("first"))).rejects.toThrow("disk failure");
    expect(saved()).toEqual(empty);
    expect(host.memory.peek([userId, "pending-media", "first"])).toBeUndefined();
    expect(host.notified.replica).toBe(0);
  });

  test("a planner that throws keeps nothing", async () => {
    const broken: PendingPlanner<void> = {
      plan: () => {
        throw new Error("planner bug");
      },
    };
    await expect(queue.enqueue(checkpoint(), broken)).rejects.toThrow("planner bug");
    expect(saved()).toEqual(empty);
  });

  test("bytes without a planned upload are a planner bug", async () => {
    const stray: PendingPlanner<void> = {
      plan: () => ({
        status: "planned",
        changes: [],
        bytes: new Map([["x", new Blob()]]),
        result: undefined,
      }),
    };
    await expect(queue.enqueue(checkpoint(), stray)).rejects.toThrow("no planned upload");
  });

  test("a multi-item Trash change whose third item is stale saves none of them", async () => {
    const changes = [
      { kind: "trash_card", id: card.id },
      { kind: "trash_deck", id: "other" },
      { kind: "trash_card", id: card.id },
    ] as const;
    expect(await queue.enqueue(checkpoint(), planTrashChanges(changes))).toEqual({
      status: "stale",
    });
    expect(saved()).toEqual(empty);
  });

  test("ordered Trash changes chain on the rows they affect", async () => {
    const changes = [
      { kind: "trash_card", id: card.id },
      { kind: "restore_card", id: card.id, targetDeckId: null },
    ] as const;
    expect(await queue.enqueue(checkpoint(), planTrashChanges(changes))).toMatchObject({
      status: "saved",
    });
    const [trashed, restored] = saved().pending;
    expect(restored?.requires).toEqual([trashed?.id ?? "missing"]);
    expect(trashed?.localTrash?.cardIds).toEqual([card.id]);
  });
});

describe("gates", () => {
  test("a read-only download, a pending reseed and a pre-epoch replica are unavailable", async () => {
    await seed(empty, { writesAllowed: false });
    expect(await queue.enqueue(checkpoint(), planNoteChange(note.id, fieldChange))).toEqual({
      status: "unavailable",
    });
    await seed({ ...empty, needsReseed: true });
    expect(await queue.enqueue(checkpoint(), planNoteChange(note.id, fieldChange))).toEqual({
      status: "unavailable",
    });
    const preEpoch = { ...snapshot, cursor: { ...snapshot.cursor, syncEpoch: undefined } };
    await seed(empty, { snapshot: preEpoch as CollectionSnapshot });
    expect(await queue.enqueue({ generation }, planNoteChange(note.id, fieldChange))).toEqual({
      status: "unavailable",
    });
    expect(saved().pending).toEqual([]);
  });

  test("Undo can still be saved while a pull waits on a rating's receipt", async () => {
    const rating = PENDING_FIXTURES[OFFLINE_RATING_VERSION];
    await seed({ pending: [rating], verified: [], needsReseed: true, awaitingReviewReceipt: true });
    const undo = await queue.enqueue({ generation }, planReviewUndo(card.deckId, "review"));
    expect(undo).toEqual({ status: "saved", result: "queued" });
    // Nothing else is writable until the replica recovers.
    expect(await queue.enqueue(checkpoint(), planNoteChange(note.id, fieldChange))).toEqual({
      status: "unavailable",
    });
  });

  test("the queue holds at most MAX_PENDING_CHANGES after a save", async () => {
    await seed({ pending: heldChanges(MAX_PENDING_CHANGES - 1), verified: [] });
    const refused = await queue.enqueue(checkpoint(), authoring("first"));
    expect(refused).toEqual({ status: "unavailable", reason: "queue-full" });
    expect(saved().pending).toHaveLength(MAX_PENDING_CHANGES - 1);
    expect(host.memory.peek([userId, "pending-media", "first"])).toBeUndefined();

    await seed({ pending: heldChanges(MAX_PENDING_CHANGES - 2), verified: [] });
    expect(await queue.enqueue(checkpoint(), authoring("first"))).toMatchObject({
      status: "saved",
    });
    expect(saved().pending).toHaveLength(MAX_PENDING_CHANGES);
  });

  test("a rating refused at the limit names it and says that reconnecting clears the queue", async () => {
    await seed({ pending: heldChanges(MAX_PENDING_CHANGES), verified: [] });
    const refused = await queue.enqueue({ generation }, await ratingPlanner());
    expect(refused).toEqual({ status: "unavailable", reason: "queue-full" });
    const message = unavailableMessage(refused);
    expect(message).toContain(`up to ${MAX_PENDING_CHANGES} Pending Changes`);
    expect(message).toContain("Reconnect to sync them and clear the queue");
    // Other refusals keep the caller's own message.
    await seed(empty, { writesAllowed: false });
    expect(unavailableMessage(await queue.enqueue({ generation }, await ratingPlanner()))).toBe(
      undefined,
    );
  });

  test("a change that needs more dependencies than an upload may name is refused before it is saved", async () => {
    // Every one of these ratings is of the same Card, so moving it to Trash depends on them all.
    const rating = PENDING_FIXTURES[OFFLINE_RATING_VERSION];
    const ratings = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        ...rating,
        id: `rating-${index}`,
        edit: { ...rating.edit, operationId: `rating-${index}` },
      }));
    const trash = () =>
      queue.enqueue(checkpoint(), planTrashChanges([{ kind: "trash_card", id: card.id }]));

    await seed({ pending: ratings(MAX_PENDING_CHANGE_DEPENDENCIES + 1), verified: [] });
    const refused = await trash();
    expect(refused).toEqual({ status: "unavailable", reason: "too-many-dependencies" });
    expect(unavailableMessage(refused)).toContain(
      `more than ${MAX_PENDING_CHANGE_DEPENDENCIES} Pending Changes. Reconnect to sync them`,
    );
    expect(saved().pending).toHaveLength(MAX_PENDING_CHANGE_DEPENDENCIES + 1);

    await seed({ pending: ratings(MAX_PENDING_CHANGE_DEPENDENCIES), verified: [] });
    expect(await trash()).toMatchObject({ status: "saved" });
    expect(saved().pending.at(-1)?.requires).toHaveLength(MAX_PENDING_CHANGE_DEPENDENCIES);
  });

  test("a verified upload keeps its place, so queueing it again never exceeds the limit", async () => {
    await seed({ pending: heldChanges(MAX_PENDING_CHANGES - 2), verified: [] });
    const lifecycle = createReplicaLifecycle(host);
    expect(await queue.enqueue(checkpoint(), authoring("first"))).toMatchObject({
      status: "saved",
    });
    const upload = saved().pending.at(-2);
    if (upload?.edit.version !== OFFLINE_MEDIA_UPLOAD_VERSION) throw new Error("Expected upload");

    // The Instance verifies the upload, but its Note change is still queued.
    const { cursor, mediaAssets } = snapshot;
    const pull = (revision: number, assets: Partial<CollectionPullChanges["mediaAssets"]>) => ({
      ...emptyPull,
      from: { ...cursor, revision: revision - 1 },
      cursor: { ...cursor, revision },
      collection: { ...snapshot.collection, revision },
      mediaAssets: { upserts: [], deletedIds: [], ...assets },
    });
    const uploaded = {
      ...(mediaAssets[0] as MediaAsset),
      ...upload.edit.command.payload,
    };
    expect(
      await lifecycle.commitPull(
        await view(),
        pull(cursor.revision + 1, { upserts: [uploaded] }),
        receiptFor(upload.edit, { resultingRevision: cursor.revision + 1 }),
      ),
    ).toBe(true);
    expect(saved().pending).toHaveLength(MAX_PENDING_CHANGES - 1);
    expect(await queue.enqueue({ generation }, planNoteChange(note.id, fieldChange))).toEqual({
      status: "unavailable",
      reason: "queue-full",
    });

    // Unused-media cleanup deletes the asset, so the upload is queued again in the place it kept.
    expect(
      await lifecycle.commitPull(
        await view(),
        pull(cursor.revision + 2, { deletedIds: ["first"] }),
      ),
    ).toBe(true);
    expect(saved().pending).toHaveLength(MAX_PENDING_CHANGES);
    expect(saved().pending.at(-2)?.edit.command).toEqual(upload.edit.command);
    expect(saved().pending.at(-1)?.requires).toEqual([saved().pending.at(-2)?.id ?? "missing"]);
  });
});

describe("records", () => {
  test("every planner's entries are keyed by operation ID, release dependents and record now", async () => {
    const rating = PENDING_FIXTURES[OFFLINE_RATING_VERSION];
    const planners: [string, () => Promise<PendingPlanner<unknown>>, OfflineSyncLedger?][] = [
      ["Note change", async () => planNoteChange(note.id, fieldChange)],
      ["Note authoring", async () => authoring("first")],
      ["Trash", async () => planTrashChanges([{ kind: "trash_card", id: card.id }])],
      ["Deck", async () => planDeckChange({ kind: "create", name: "New", parentDeckId: null })],
      [
        "settings",
        async () =>
          planStudySettings({
            kind: "collection_preferences",
            after: { timezone: "UTC", timezoneAutomatic: true, dayRolloverHour: 5 },
          }),
      ],
      ["rating", ratingPlanner],
      [
        "Undo",
        async () => planReviewUndo(card.deckId, "review"),
        { pending: [rating], verified: [] },
      ],
    ];
    for (const [name, planner, ledger] of planners) {
      await seed(ledger);
      const before = saved().pending.length;
      const result = await queue.enqueue({ generation }, await planner());
      expect([name, result.status]).toEqual([name, "saved"]);
      const added = saved().pending.slice(before);
      expect([name, added.length > 0]).toEqual([name, true]);
      for (const entry of added) {
        expect([name, entry.id, entry.releasesDependents, entry.authoredAt]).toEqual([
          name,
          entry.edit.operationId,
          true,
          NOW,
        ]);
      }
    }
  });
});

describe("a quota error", () => {
  test("plans again after reclaiming downloaded copies, and saves only the second attempt", async () => {
    await seed(empty, { downloadedCopies: new Map([["copy", new Blob(["bytes"])]]) });
    host.memory.failPut((key) => key[1] === "pending-note-edit", quota());
    const planner = planNoteChange(note.id, fieldChange);
    const attempts: string[] = [];
    const result = await queue.enqueue(checkpoint(), {
      plan(view) {
        const plan = planner.plan(view);
        if (plan.status === "planned") attempts.push(plan.changes[0]?.edit.operationId ?? "");
        return plan;
      },
    });
    expect(result).toEqual({ status: "saved", result: undefined });
    expect(attempts).toHaveLength(2);
    expect(saved().pending.map(({ id }) => id)).toEqual([attempts[1] ?? "missing"]);
    expect(host.notified).toEqual({ replica: 1, downloadedMedia: 1 });
  });
});

describe("notification and sync", () => {
  test("a save notifies once and starts one sync for the replica's User", async () => {
    await queue.enqueue(checkpoint(), planNoteChange(note.id, fieldChange));
    expect(host.notified.replica).toBe(1);
    expect(synced).toEqual([userId]);
  });

  test("study settings sync too", async () => {
    const result = await queue.enqueue(
      { generation },
      planStudySettings({
        kind: "deck_preset_create",
        name: "Fast",
        config: DEFAULT_DECK_PRESET_CONFIG,
      }),
    );
    expect(result).toMatchObject({ status: "saved", result: { presetId: expect.any(String) } });
    expect(synced).toEqual([userId]);
  });

  test("an Undo saved as a conflict notifies but does not sync", async () => {
    // A verified rating whose Card no longer matches the state Undo would restore.
    const rating = PENDING_FIXTURES[OFFLINE_RATING_VERSION];
    const reviewUndo = {
      syncEpoch: rating.edit.syncEpoch,
      reviewId: "review",
      targetDeckId: card.deckId,
      cardId: card.id,
      noteId: note.id,
      cards: [{ id: card.id, before: card.scheduling, after: "changed since" }],
      addedLeechTag: false,
      reviewedAt: NOW,
      studyDay: rating.edit.command.payload.studyDay,
      usage: { newCount: 1, reviewCount: 0 },
    };
    await seed({
      pending: [],
      verified: [
        {
          id: rating.id,
          label: "Rate Card: Good",
          receipt: receiptFor(rating.edit, { reviewUndo }),
          releasesDependents: true,
        },
      ],
    });
    const result = await queue.enqueue({ generation }, planReviewUndo(card.deckId, "review"));
    expect(result).toEqual({ status: "saved", result: "conflict" });
    expect(saved().pending.map(({ problem }) => problem?.kind)).toEqual(["conflict"]);
    expect(host.notified.replica).toBe(1);
    expect(synced).toEqual([]);
  });

  test("refusals and a settings no-op neither notify nor sync", async () => {
    await queue.enqueue({ generation: "other" }, planNoteChange(note.id, fieldChange));
    await queue.enqueue(
      checkpoint(),
      planDeckChange({ kind: "create", name: "a::b", parentDeckId: null }),
    );
    const same = await queue.enqueue(
      { generation },
      planStudySettings({
        kind: "collection_preferences",
        after: { timezone: "UTC", timezoneAutomatic: true, dayRolloverHour: 4 },
      }),
    );
    expect(same).toEqual({ status: "saved", result: {} });
    await seed(empty, { writesAllowed: false });
    await queue.enqueue(checkpoint(), planNoteChange(note.id, fieldChange));
    expect(host.notified.replica).toBe(0);
    expect(synced).toEqual([]);
  });

  test("an invalid Deck change passes its message through", async () => {
    const result = await queue.enqueue(
      checkpoint(),
      planDeckChange({ kind: "create", name: "a::b", parentDeckId: null }),
    );
    expect(result).toMatchObject({ status: "invalid", message: expect.stringContaining("::") });
  });
});

describe("resolution", () => {
  const upload = PENDING_FIXTURES[OFFLINE_MEDIA_UPLOAD_VERSION];
  const assetId = upload.edit.command.payload.id;
  const conflict = { kind: "conflict", message: "Changed on the Instance.", revision: 10 } as const;

  test("keep drops the entry and its bytes once nothing depends on them, without syncing", async () => {
    const uploadConflict = { ...upload, problem: conflict };
    await seed(
      { pending: [uploadConflict], verified: [] },
      { pendingMedia: new Map([[assetId, new Blob(["png"])]]) },
    );
    expect(await queue.resolve(await view(), uploadConflict, { kind: "keep" })).toBe(true);
    expect(saved().pending).toEqual([]);
    expect(host.memory.peek([userId, "pending-media", assetId])).toBeUndefined();
    expect(host.notified.replica).toBe(1);
    expect(synced).toEqual([]);
  });

  test("apply rewrites the change, keeps the bytes it requires, and syncs", async () => {
    const change = PENDING_FIXTURES[OFFLINE_NOTE_CHANGE_VERSION];
    const instance = {
      ...snapshot,
      notes: [{ ...note, fields: { ...note.fields, Back: "Theirs" } }],
    };
    const conflicted = { ...change, requires: [upload.id], problem: conflict };
    // The upload is verified, but its bytes stay while the Note change still requires it.
    const verifiedUpload = {
      id: upload.id,
      label: "Attach diagram.png",
      receipt: receiptFor(upload.edit),
      releasesDependents: true,
      mediaUpload: upload.edit.command.payload,
    };
    await seed(
      { pending: [conflicted], verified: [verifiedUpload] },
      { snapshot: instance, pendingMedia: new Map([[assetId, new Blob(["png"])]]) },
    );
    const current = await view();
    expect(await queue.resolve(current, conflicted, { kind: "apply" })).toBe(true);
    const rewritten = saved().pending[0];
    expect(rewritten?.id).toBe(change.id);
    expect(rewritten?.edit.operationId).not.toBe(change.edit.operationId);
    expect(host.memory.peek([userId, "pending-media", assetId])).toBeInstanceOf(Blob);
    expect(synced).toEqual([userId]);
  });

  test("a write against another revision is refused", async () => {
    const change = { ...PENDING_FIXTURES[OFFLINE_NOTE_CHANGE_VERSION], problem: conflict };
    await seed({ pending: [change], verified: [] });
    const current = await view();
    const moved = {
      ...current,
      snapshot: { ...current.snapshot, cursor: { ...current.snapshot.cursor, revision: 9 } },
    };
    expect(await queue.resolve(moved, change, { kind: "apply" })).toBe(false);
    expect(host.notified.replica).toBe(0);
  });
});

describe("automatic time zone queueing", () => {
  test("queues once when moving forward, waits on backward Study Day, ignores fixed and invalid zones", async () => {
    // At NOW = 2050-01-01T12:00:00Z: LA is 04:00 (2050-01-01), Tokyo is 21:00 (2050-01-01).
    // At 2050-01-01T10:00:00Z: Tokyo is 19:00 (2050-01-01), LA is 02:00 (2049-12-31 -> backward).
    const laSnapshot: CollectionSnapshot = {
      ...snapshot,
      collection: {
        ...snapshot.collection,
        timezone: "America/Los_Angeles",
        timezoneAutomatic: true,
      },
    };
    await seed(empty, { snapshot: laSnapshot });

    // Invalid zone changes nothing.
    expect(await queue.enqueue({ generation }, planAutomaticTimezone("Mars/Olympus_Mons"))).toEqual(
      {
        status: "saved",
        result: {},
      },
    );
    expect(saved().pending).toHaveLength(0);

    // Forward LA -> Tokyo queues once; repeating is a no-op because overlay already shows Tokyo.
    expect(await queue.enqueue({ generation }, planAutomaticTimezone("Asia/Tokyo"))).toEqual({
      status: "saved",
      result: { updatedTimezone: "Asia/Tokyo" },
    });
    expect(saved().pending).toHaveLength(1);
    expect(await queue.enqueue({ generation }, planAutomaticTimezone("Asia/Tokyo"))).toEqual({
      status: "saved",
      result: {},
    });
    expect(saved().pending).toHaveLength(1);

    // Fixed mode ignores automatic updates.
    const fixedSnapshot: CollectionSnapshot = {
      ...laSnapshot,
      collection: { ...laSnapshot.collection, timezoneAutomatic: false },
    };
    await seed(empty, { snapshot: fixedSnapshot });
    expect(await queue.enqueue({ generation }, planAutomaticTimezone("Asia/Tokyo"))).toEqual({
      status: "saved",
      result: {},
    });
    expect(saved().pending).toHaveLength(0);

    // Pre-upgrade snapshots missing timezoneAutomatic default to Automatic.
    const { timezoneAutomatic: _omitted, ...legacyCollection } = laSnapshot.collection;
    const legacySnapshot = {
      ...laSnapshot,
      collection: legacyCollection,
    } as unknown as CollectionSnapshot;
    await seed(empty, { snapshot: legacySnapshot });
    expect((await view()).snapshot.collection.timezoneAutomatic).toBe(true);
    expect(await queue.enqueue({ generation }, planAutomaticTimezone("Asia/Tokyo"))).toEqual({
      status: "saved",
      result: { updatedTimezone: "Asia/Tokyo" },
    });

    // Backward Study Day (Tokyo -> LA at 10:00 UTC) waits and queues nothing.
    host = memoryReplicaHost();
    synced = [];
    queue = createPendingQueue({
      access: createReplicaAccess(host),
      now: () => Date.UTC(2050, 0, 1, 10),
      requestSync: (user) => synced.push(user),
    });
    const tokyoSnapshot: CollectionSnapshot = {
      ...snapshot,
      collection: { ...snapshot.collection, timezone: "Asia/Tokyo", timezoneAutomatic: true },
    };
    ({ generation } = await seedReadyReplica(host, tokyoSnapshot, empty));
    expect(
      await queue.enqueue({ generation }, planAutomaticTimezone("America/Los_Angeles")),
    ).toEqual({ status: "saved", result: {} });
    expect(saved().pending).toHaveLength(0);
  });
});
