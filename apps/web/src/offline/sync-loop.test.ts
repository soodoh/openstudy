import { beforeEach, describe, expect, test } from "bun:test";
import {
  type CollectionPull,
  type CollectionReseed,
  type CollectionSnapshot,
  type DomainCommandReceipt,
  type Note,
  OFFLINE_NOTE_CHANGE_VERSION,
  OFFLINE_NOTE_EDIT_HEADER,
  type StudyUsageBaseline,
  type SupportedPendingChange,
} from "@openstudy/domain";
import { OfflineCollectionBusyError } from "./editor-lock";
import {
  grantCookies,
  type MemoryReplicaHost,
  memoryReplica,
  memoryReplicaHost,
  seedReadyReplica,
  testGrant,
} from "./memory-replica";
import {
  collectionId,
  fixtureRevision,
  fixtureSnapshot,
  note,
  PENDING_FIXTURES,
  receiptFor,
  syncEpoch,
} from "./pending-fixtures";
import type { OfflineReplicaView } from "./replica-access";
import type { ReplicaLifecycle } from "./replica-lifecycle";
import type { OfflinePendingChange, OfflineSyncLedger } from "./sync-ledger";
import { createSyncLoop, type SyncLoop } from "./sync-loop";

// The whole offline sync loop (enqueue, upload, receipt, pull, reseed, recover) over the in-memory
// replica and a fake Instance, so the races the offline Playwright specs cover reproduce here.

const userId = fixtureSnapshot.collection.userId;
const change = PENDING_FIXTURES[OFFLINE_NOTE_CHANGE_VERSION];
/** A second Note change that read `change`, so it uploads only after `change` is verified. */
const dependent: OfflinePendingChange = {
  ...change,
  id: "change-tags",
  requires: [change.id],
  edit: {
    ...change.edit,
    operationId: "change-tags",
    command: {
      type: "note.offline_change",
      payload: {
        id: note.id,
        resolution: false,
        dependsOn: [],
        change: { kind: "tags", add: ["offline"], remove: [] },
      },
    },
  },
};
const empty: OfflineSyncLedger = { pending: [], verified: [] };
/** `pending-fixtures.ts` sets the fixture snapshot's baseline. */
const studyUsage = fixtureSnapshot.studyUsage as StudyUsageBaseline;
const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });

function snapshotAt(revision: number, notes: readonly Note[] = fixtureSnapshot.notes) {
  return {
    ...fixtureSnapshot,
    cursor: { collectionId, revision, syncEpoch },
    collection: { ...fixtureSnapshot.collection, revision },
    notes,
  } satisfies CollectionSnapshot;
}

type Request =
  | { readonly kind: "pull"; readonly revision: number }
  | { readonly kind: "change"; readonly operationId: string }
  | { readonly kind: "snapshot"; readonly operationIds: readonly string[] };

/**
 * One Collection on an Instance: applies each operation once (a retry answers the same receipt)
 * and answers pulls and reseeds from its current revision.
 */
class FakeInstance {
  revision = fixtureRevision;
  readonly receipts = new Map<string, DomainCommandReceipt>();
  readonly requests: Request[] = [];
  readonly posted: SupportedPendingChange[] = [];
  /** Notes the next pulls upsert, as if another device changed them. */
  changedNotes: Note[] = [];
  /** Answers for the next pulls, in order; `undefined` answers the computed changes. */
  readonly pullAnswers: (CollectionPull | undefined)[] = [];
  /** The next upload is applied, but its answer never reaches the browser. */
  loseNextAnswer = false;
  /** The next upload answers this rejection instead of applying. */
  rejectNext: { readonly status: number; readonly body: object } | undefined;
  /** The most Pending Changes a reseed may submit; Instances up to 0.3.13 answer 400 above 50. */
  reseedLimit = Number.POSITIVE_INFINITY;
  /** The status of a reseed over `reseedLimit`. */
  reseedRefusal = 400;
  /** Runs once, while the next request of that kind is in flight, before the Instance answers. */
  readonly before: {
    [K in Request["kind"]]?: (request: Extract<Request, { kind: K }>) => unknown;
  } = {};

  private async received(request: Request) {
    this.requests.push(request);
    const hook = this.before[request.kind] as ((request: Request) => unknown) | undefined;
    delete this.before[request.kind];
    await hook?.(request);
  }

  readonly transport = {
    pull: async (query: URLSearchParams) => {
      const from = Number(query.get("revision"));
      await this.received({ kind: "pull", revision: from });
      expect(query.get("collectionId")).toBe(collectionId);
      expect(query.get("syncEpoch")).toBe(syncEpoch);
      const scripted = this.pullAnswers.shift();
      if (scripted) return json(scripted);
      const rows = <T>(upserts: readonly T[] = []) => ({ upserts, deletedIds: [] });
      const changes: CollectionPull = {
        kind: "changes",
        from: { collectionId, revision: from, syncEpoch },
        cursor: { collectionId, revision: this.revision, syncEpoch },
        updatedAt: 2,
        studyUsage,
        collection: { ...fixtureSnapshot.collection, revision: this.revision },
        notes: rows(from < this.revision ? this.changedNotes : []),
        cards: rows(),
        tags: rows(),
        decks: rows(),
        deckPresets: rows(),
        mediaAssets: rows(),
      };
      return json(changes);
    },
    postChange: async (posted: string, payload: SupportedPendingChange) => {
      expect(posted).toBe(userId);
      this.posted.push(payload);
      await this.received({ kind: "change", operationId: payload.operationId });
      const rejection = this.rejectNext;
      if (rejection) {
        this.rejectNext = undefined;
        return json(rejection.body, { status: rejection.status });
      }
      let receipt = this.receipts.get(payload.operationId);
      if (receipt) {
        receipt = { ...receipt, replayed: true };
      } else {
        this.revision++;
        receipt = receiptFor(payload, { resultingRevision: this.revision });
        this.receipts.set(payload.operationId, receipt);
      }
      if (this.loseNextAnswer) {
        this.loseNextAnswer = false;
        throw new TypeError("Failed to fetch");
      }
      return json({ receipt });
    },
    postMedia: () => Promise.reject(new Error("No Media Asset uploads in these tests.")),
    postSnapshot: async (posted: string, body: object) => {
      expect(posted).toBe(userId);
      const { pending } = body as { readonly pending: readonly SupportedPendingChange[] };
      const operationIds = pending.map(({ operationId }) => operationId);
      await this.received({ kind: "snapshot", operationIds });
      if (operationIds.length > this.reseedLimit)
        return json({ error: "Refused." }, { status: this.reseedRefusal });
      const recovery: CollectionReseed = {
        snapshot: snapshotAt(this.revision),
        sameInstanceHistory: true,
        verified: operationIds.flatMap((id) => this.receipts.get(id) ?? []),
        replayable: [],
      };
      return json(recovery, { headers: { [OFFLINE_NOTE_EDIT_HEADER]: "1" } });
    },
  };
}

let host: MemoryReplicaHost;
let replica: ReplicaLifecycle;
let instance: FakeInstance;
let loop: SyncLoop;

beforeEach(() => {
  host = memoryReplicaHost();
  replica = memoryReplica(host);
  instance = new FakeInstance();
  loop = createSyncLoop({
    replica,
    pullTransport: instance.transport,
    uploadTransport: instance.transport,
    checkSession: async ({ grant }) => (grant === replica.access.grant() ? "active" : "expired"),
    withSyncLock: (run) => run(),
  });
});

async function current(): Promise<OfflineReplicaView> {
  const view = await replica.readReplica(userId);
  if (!view) throw new Error("Expected a ready replica");
  return view;
}

/** Downloads a fresh replica, as Sync Hub does after opt-out. */
async function downloadAgain(snapshot: CollectionSnapshot = fixtureSnapshot) {
  host.snapshotResponse = async () =>
    json(snapshot, { headers: { [OFFLINE_NOTE_EDIT_HEADER]: "1" } });
  await replica.seed(userId);
}

test("a pass pulls, uploads each Pending Change once, and verifies its receipt", async () => {
  await seedReadyReplica(host, fixtureSnapshot, { pending: [change], verified: [] });
  expect(await loop.sync(userId)).toBe(true);
  expect(instance.requests).toEqual([
    { kind: "pull", revision: fixtureRevision },
    { kind: "change", operationId: change.id },
    { kind: "pull", revision: fixtureRevision },
  ]);
  const { snapshot, sync } = await current();
  expect(snapshot.cursor.revision).toBe(fixtureRevision + 1);
  expect(sync.pending).toEqual([]);
  expect(sync.verified.map(({ id, receipt }) => [id, receipt.resultingRevision])).toEqual([
    [change.id, fixtureRevision + 1],
  ]);
});

test("a lost acknowledgement leaves the change queued, and the retry verifies it once", async () => {
  await seedReadyReplica(host, fixtureSnapshot, { pending: [change], verified: [] });
  instance.loseNextAnswer = true;
  expect(await loop.sync(userId)).toBe(false);
  // The Instance applied it; the device cannot know, so the change stays queued unchanged.
  expect(instance.revision).toBe(fixtureRevision + 1);
  expect((await current()).sync).toEqual({ pending: [change], verified: [] });

  expect(await loop.sync(userId)).toBe(true);
  expect(instance.posted.map(({ operationId }) => operationId)).toEqual([change.id, change.id]);
  // The retry answered the original receipt instead of applying the change again.
  expect(instance.revision).toBe(fixtureRevision + 1);
  const { snapshot, sync } = await current();
  expect(snapshot.cursor.revision).toBe(fixtureRevision + 1);
  expect(sync.pending).toEqual([]);
  expect(sync.verified.map(({ id, receipt }) => [id, receipt.replayed])).toEqual([
    [change.id, true],
  ]);
});

test("a reseed in the middle of a pass keeps the Pending Changes it did not submit", async () => {
  await seedReadyReplica(host, fixtureSnapshot, { pending: [change, dependent], verified: [] });
  const before = await current();
  // The pull after the first receipt crosses a history gap the Instance cannot replay.
  instance.pullAnswers.push(undefined, { kind: "reseed-required" });

  expect(await loop.sync(userId)).toBe(true);
  expect(instance.requests).toEqual([
    { kind: "pull", revision: fixtureRevision },
    { kind: "change", operationId: change.id },
    { kind: "pull", revision: fixtureRevision },
    // The dependent change still waited on its prerequisite, so only that one was submitted.
    { kind: "snapshot", operationIds: [change.id] },
    { kind: "pull", revision: fixtureRevision + 1 },
    { kind: "change", operationId: dependent.id },
    { kind: "pull", revision: fixtureRevision + 1 },
  ]);
  // It names its prerequisite, which the reseed verified.
  expect(instance.posted[1]?.command.payload).toMatchObject({ dependsOn: [change.id] });
  const after = await current();
  expect(after.generation).not.toBe(before.generation);
  expect(after.replicaId).toBe(before.replicaId);
  expect(after.snapshot.cursor.revision).toBe(fixtureRevision + 2);
  expect(after.sync.pending).toEqual([]);
  expect(after.sync.verified.map(({ id }) => id)).toEqual([dependent.id, change.id]);
});

describe("a reseed of more than 50 Pending Changes", () => {
  const queued = Array.from(
    { length: 120 },
    (_, index): OfflinePendingChange => ({
      ...change,
      id: `change-${index}`,
      edit: { ...change.edit, operationId: `change-${index}` },
    }),
  );
  const ids = queued.map(({ id }) => id);
  const submitted = () =>
    instance.requests.flatMap((request) =>
      request.kind === "snapshot" ? [request.operationIds.length] : [],
    );

  beforeEach(async () => {
    await seedReadyReplica(host, fixtureSnapshot, {
      pending: queued,
      verified: [],
      needsReseed: true,
    });
    // The Instance already applied them all, but the device never saw the receipts.
    for (const { edit } of queued) await instance.transport.postChange(userId, edit);
    instance.requests.length = 0;
  });

  test("submits them all at once to an Instance that accepts them", async () => {
    expect(await loop.sync(userId)).toBe(true);
    expect(submitted()).toEqual([120]);
    expect((await current()).sync.pending).toEqual([]);
  });

  test.each([
    ["an older Instance that accepts 50", 400],
    ["a proxy that refuses the body size", 413],
  ])("submits batches to %s, and verifies each change", async (_name, status) => {
    instance.reseedLimit = 50;
    instance.reseedRefusal = status;
    expect(await loop.sync(userId)).toBe(true);
    expect(submitted()).toEqual([120, 50, 50, 20]);
    const batches = instance.requests.flatMap((request) =>
      request.kind === "snapshot" && request.operationIds.length <= 50 ? request.operationIds : [],
    );
    expect(batches).toEqual(ids);
    const { sync, snapshot } = await current();
    expect(sync.pending).toEqual([]);
    expect(sync.needsReseed).toBe(false);
    expect(snapshot.cursor.revision).toBe(instance.revision);
  });

  test("keeps the replica when the Collection changes between batches, and recovers on the next pass", async () => {
    instance.reseedLimit = 50;
    instance.before.snapshot = () => {
      // After the refused request, the next one is the first batch; change the Collection after it.
      instance.before.snapshot = () => {
        instance.before.snapshot = () => {
          instance.revision++;
        };
      };
    };
    expect(await loop.sync(userId)).toBe(false);
    const kept = await current();
    expect(kept.sync.needsReseed).toBe(true);
    expect(kept.sync.pending.map(({ id }) => id)).toEqual(ids);
    expect(kept.snapshot).toEqual(fixtureSnapshot);

    expect(await loop.sync(userId)).toBe(true);
    expect((await current()).sync.pending).toEqual([]);
  });

  test("a temporary refusal is retried later, not split", async () => {
    instance.reseedLimit = 50;
    instance.reseedRefusal = 503;
    expect(await loop.sync(userId)).toBe(false);
    expect(submitted()).toEqual([120]);
    expect((await current()).sync.needsReseed).toBe(true);
  });
});

describe("a grant change while an upload is in flight", () => {
  test.each([
    ["the User signs in with a new grant", () => grantCookies(testGrant())],
    ["the grant is locked", () => grantCookies(host.grant, { locked: true })],
    ["the User signs out on this device", () => grantCookies(host.grant, { signedOut: true })],
  ])("%s: the receipt is never pulled or recorded", async (_name, cookies) => {
    await seedReadyReplica(host, fixtureSnapshot, { pending: [change], verified: [] });
    instance.before.change = () => {
      host.cookieJar = cookies();
    };
    expect(await loop.sync(userId)).toBe(false);
    expect(instance.requests.map(({ kind }) => kind)).toEqual(["pull", "change"]);
    expect(host.memory.peek([userId, "pending-note-edit"])).toEqual({
      pending: [change],
      verified: [],
    });
  });

  test("a conflict answered after the grant changed is not held under the new grant", async () => {
    await seedReadyReplica(host, fixtureSnapshot, { pending: [change], verified: [] });
    const replicas = host.notified.replica;
    instance.rejectNext = {
      status: 409,
      body: { code: "OFFLINE_NOTE_CONFLICT", error: "Changed.", currentRevision: 11 },
    };
    instance.before.change = () => {
      host.cookieJar = grantCookies(testGrant());
    };
    expect(await loop.sync(userId)).toBe(false);
    expect(instance.requests.map(({ kind }) => kind)).toEqual(["pull", "change"]);
    expect(host.memory.peek([userId, "pending-note-edit"])).toEqual({
      pending: [change],
      verified: [],
    });
    expect(host.notified.replica).toBe(replicas);
  });
});

describe("a late response after the replica was replaced", () => {
  const instanceNote: Note = { ...note, fields: { ...note.fields, Back: "From another device" } };

  test("a pull answered after opt-out and a fresh download never writes to the new replica", async () => {
    await seedReadyReplica(host, fixtureSnapshot);
    const old = await current();
    instance.revision = fixtureRevision + 1;
    instance.changedNotes = [instanceNote];
    instance.before.pull = async () => {
      await replica.optOut();
      await downloadAgain();
    };
    expect(await loop.sync(userId)).toBe(false);
    const fresh = await current();
    expect(fresh.generation).not.toBe(old.generation);
    expect(fresh.replicaId).not.toBe(old.replicaId);
    expect(fresh.snapshot).toEqual(fixtureSnapshot);
    expect(fresh.sync).toEqual(empty);
  });

  test("an upload receipt answered after discard and a fresh download is not recorded", async () => {
    await seedReadyReplica(host, fixtureSnapshot, { pending: [change], verified: [] });
    instance.before.change = async () => {
      expect(await replica.clear(host.grant, { reviewedOperationIds: new Set([change.id]) })).toBe(
        "cleared",
      );
      await downloadAgain();
    };
    expect(await loop.sync(userId)).toBe(false);
    // The late receipt's pull reached the Instance, but its answer was for the old replica.
    expect(instance.requests.map(({ kind }) => kind)).toEqual(["pull", "change", "pull"]);
    const fresh = await current();
    expect(fresh.snapshot).toEqual(fixtureSnapshot);
    expect(fresh.sync).toEqual(empty);
  });

  test("opt-out is refused while a reseed is in flight, so its answer has a replica to match", async () => {
    await seedReadyReplica(host, fixtureSnapshot, { ...empty, needsReseed: true });
    let optOut: unknown;
    instance.before.snapshot = async () => {
      optOut = await replica.optOut().catch((error: unknown) => error);
    };
    expect(await loop.sync(userId)).toBe(true);
    expect(optOut).toBeInstanceOf(OfflineCollectionBusyError);
    expect(instance.requests.map(({ kind }) => kind)).toEqual(["snapshot", "pull"]);
    expect((await current()).sync.needsReseed).toBe(false);
  });
});

test("a new grant recovers sealed Pending Changes, then the loop uploads them", async () => {
  await seedReadyReplica(host, fixtureSnapshot, { pending: [change], verified: [] });
  const sealed = await current();
  const grant = testGrant();
  host.cookieJar = grantCookies(grant);
  // The sealed replica belongs to the old grant: nothing to sync until it is recovered.
  expect(await loop.sync(userId)).toBe(false);
  expect(instance.requests).toEqual([]);

  expect(await replica.recover({ grant, userId })).toBe(true);
  expect(await loop.sync(userId)).toBe(true);
  const recovered = await current();
  expect(recovered.grant).toBe(grant);
  expect(recovered.generation).not.toBe(sealed.generation);
  expect(recovered.sync.pending).toEqual([]);
  expect(recovered.sync.verified.map(({ id }) => id)).toEqual([change.id]);
});
