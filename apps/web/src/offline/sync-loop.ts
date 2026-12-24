import {
  COLLECTION_PULL_VERSION,
  type CollectionPull,
  type CollectionReseed,
  type DomainCommandReceipt,
  OFFLINE_NOTE_EDIT_HEADER,
  type SupportedPendingChange,
} from "@openstudy/domain";
import type { OfflineGrantOwner } from "./identity";
import {
  type UploadPort,
  type UploadTransport,
  uploadPayload,
  uploadPendingChange,
} from "./pending-upload";
import { type OfflineReplicaView, sameCursor } from "./replica-access";
import type { ReplicaLifecycle } from "./replica-lifecycle";
import type { OfflineSessionStatus } from "./session";
import { dependencyReceipts } from "./sync-ledger";
import type { SyncTransport } from "./sync-transport";

/** The pull transport: canonical changes after a cursor, and a fresh snapshot for a reseed. */
export type PullTransport = Pick<SyncTransport, "pull" | "postSnapshot">;

export interface SyncLoopOptions {
  readonly replica: ReplicaLifecycle;
  readonly pullTransport: PullTransport;
  readonly uploadTransport: UploadTransport;
  /** Asks the Instance whether `grant`'s User still has an active session. */
  checkSession(owner: OfflineGrantOwner): Promise<OfflineSessionStatus>;
  /** Serializes passes across tabs (Web Locks in the browser). */
  withSyncLock<T>(run: () => Promise<T>): Promise<T>;
}

export interface SyncLoop {
  /**
   * Pulls, uploads queued Pending Changes, and reseeds when the Instance asks; true when the
   * replica is caught up. Only one pass runs at a time; `afterCurrent` queues a fresh pass behind
   * the one in flight, because a save may come after that pass read the queue.
   */
  sync(userId?: string, options?: { readonly afterCurrent?: boolean }): Promise<boolean>;
}

/** The most Pending Changes a reseed request may submit to an Instance up to 0.3.13. */
const LEGACY_RESEED_LIMIT = 50;

interface ReseedAnswer {
  readonly recovery: CollectionReseed;
  readonly writesAllowed: boolean;
}

async function readReseed(response: Response): Promise<ReseedAnswer | null> {
  if (!response.ok) return null;
  return {
    recovery: (await response.json()) as CollectionReseed,
    writesAllowed: response.headers.get(OFFLINE_NOTE_EDIT_HEADER) === "1",
  };
}

/**
 * Submits every ready Pending Change in one request. An older Instance answers `400` to more than
 * `LEGACY_RESEED_LIMIT`, and a proxy may answer `413` to a large body; then it submits them in
 * batches of that size and joins the answers. Null leaves the reseed for a later pass.
 */
async function requestReseed(
  post: (pending: readonly SupportedPendingChange[]) => Promise<Response>,
  pending: readonly SupportedPendingChange[],
): Promise<ReseedAnswer | null> {
  const response = await post(pending);
  if (pending.length <= LEGACY_RESEED_LIMIT || (response.status !== 400 && response.status !== 413))
    return readReseed(response);
  let latest: ReseedAnswer | null = null;
  const verified: DomainCommandReceipt[] = [];
  const replayable: string[] = [];
  for (let start = 0; start < pending.length; start += LEGACY_RESEED_LIMIT) {
    const batch = pending.slice(start, start + LEGACY_RESEED_LIMIT);
    const answer = await readReseed(await post(batch));
    if (!answer) return null;
    // The receipts are published with one snapshot, so every answer must describe the same one.
    const { cursor } = answer.recovery.snapshot;
    if (latest && !sameCursor(latest.recovery.snapshot.cursor, cursor)) return null;
    latest = answer;
    verified.push(...answer.recovery.verified);
    replayable.push(...answer.recovery.replayable);
  }
  return latest && { ...latest, recovery: { ...latest.recovery, verified, replayable } };
}

/**
 * The offline sync loop: pull, upload with receipts, then reseed or recover. The browser binds it
 * to IndexedDB and `fetch` (`replica-sync.ts`); unit tests bind the in-memory replica and fakes.
 */
export function createSyncLoop(options: SyncLoopOptions): SyncLoop {
  const { replica, pullTransport, uploadTransport, checkSession, withSyncLock } = options;
  const currentGrant = () => replica.access.grant();

  async function pull(
    current: OfflineReplicaView,
    receipt?: DomainCommandReceipt,
  ): Promise<boolean> {
    if (current.grant !== currentGrant()) return false;
    const { collectionId, revision, syncEpoch } = current.snapshot.cursor;
    const query = new URLSearchParams({
      collectionId,
      revision: String(revision),
      version: String(COLLECTION_PULL_VERSION),
    });
    if (syncEpoch) query.set("syncEpoch", syncEpoch);
    const response = await pullTransport.pull(query);
    if (!response.ok) return false;
    const changes = (await response.json()) as CollectionPull | null;
    if (!changes || typeof changes !== "object") return false;
    return replica.commitPull(current, changes, receipt);
  }

  function reseed(current: OfflineReplicaView): Promise<boolean> {
    return replica.withoutEditors(async () => {
      if (current.grant !== currentGrant()) return false;
      const { collectionId, syncEpoch } = current.snapshot.cursor;
      const pending = current.sync.pending.flatMap(
        (entry) => uploadPayload(current.sync, entry) ?? [],
      );
      const answer = await requestReseed(
        (submitted) =>
          pullTransport.postSnapshot(current.snapshot.collection.userId, {
            collectionId,
            syncEpoch,
            pending: submitted,
          }),
        pending,
      );
      if (!answer) return false;
      return replica.commitReseed(
        current,
        answer.recovery,
        answer.writesAllowed,
        new Set(pending.map(({ operationId }) => operationId)),
      );
    });
  }

  function uploadPort(current: OfflineReplicaView): UploadPort {
    const userId = current.snapshot.collection.userId;
    return {
      transport: uploadTransport,
      userId,
      cursor: current.snapshot.cursor,
      grantCurrent: () => current.grant === currentGrant(),
      pendingMedia: async (assetId) => (await replica.readPendingMedia([assetId])).get(assetId),
      hold: (operationId, problem) => replica.holdChange(current.generation, operationId, problem),
      pull: (receipt) => pull(current, receipt),
      async stillBlocked(entryId) {
        const latest = await replica.readReplica(userId);
        const entry = latest?.sync.pending.find(({ id }) => id === entryId);
        return Boolean(latest && entry && dependencyReceipts(latest.sync, entry) === null);
      },
    };
  }

  async function exchange(initial: OfflineReplicaView, userId: string): Promise<boolean> {
    // Read-only replicas also pull. Never upload through a known gap.
    if (!(await pull(initial))) return false;
    if (!initial.writesAllowed) return true;
    const attempted = new Set<string>();
    for (;;) {
      const current = await replica.readReplica(userId);
      if (!current || current.generation !== initial.generation) return false;
      if (current.sync.needsReseed) return true;
      const next = current.sync.pending.find(
        (entry) =>
          !entry.problem &&
          !attempted.has(entry.edit.operationId) &&
          dependencyReceipts(current.sync, entry) !== null,
      );
      if (!next) return true;
      attempted.add(next.edit.operationId);
      if (!(await uploadPendingChange(current.sync, next, uploadPort(current)))) return false;
    }
  }

  async function pass(grant: string, expectedUserId: string | undefined): Promise<boolean> {
    const initial = await replica.readReplica(expectedUserId);
    if (!initial || initial.grant !== grant) return false;
    const userId = initial.snapshot.collection.userId;
    if ((await checkSession({ grant, userId })) !== "active") return false;
    const exchanged = !initial.sync.needsReseed && (await exchange(initial, userId));
    const stale = await replica.readReplica(userId);
    if (stale?.generation !== initial.generation) return false;
    if (!stale.sync.needsReseed) return exchanged;
    if (!(await reseed(stale))) return false;
    // At most one reseed per sync attempt. If the Instance changes again, leave it retryable.
    const refreshed = await replica.readReplica(userId);
    return Boolean(
      refreshed &&
        refreshed.grant === grant &&
        !refreshed.sync.needsReseed &&
        (await exchange(refreshed, userId)),
    );
  }

  // Serialize writes across tabs: a rejected upload must not become eligible for
  // resolution while another tab is still uploading that same operation.
  let activeSync: { grant: string; pass: Promise<boolean> } | undefined;
  return {
    async sync(userId, syncOptions) {
      const grant = currentGrant();
      if (!grant) return false;
      // A save or explicit retry may come after the active pass has read the queue.
      if (activeSync && (syncOptions?.afterCurrent || activeSync.grant !== grant))
        await activeSync.pass;
      if (grant !== currentGrant()) return false;
      activeSync ??= {
        grant,
        pass: withSyncLock(() => pass(grant, userId))
          .catch(() => false) // Transport or storage failures leave work queued.
          .finally(() => {
            activeSync = undefined;
          }),
      };
      return activeSync.pass;
    },
  };
}
