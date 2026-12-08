import {
  COLLECTION_PULL_VERSION,
  type CollectionPull,
  type CollectionReseed,
  type DomainCommandReceipt,
  OFFLINE_NOTE_EDIT_HEADER,
} from "@openstudy/domain";
import { withoutOfflineEditors } from "./editor-lock";
import { readOfflineGrant } from "./identity";
import { type UploadPort, uploadPayload, uploadPendingChange } from "./pending-upload";
import {
  commitOfflinePull,
  commitOfflineReseed,
  holdOfflineChange,
  type OfflineReplicaView,
  readOfflinePendingMedia,
  readOfflineReplica,
} from "./replica";
import { checkOfflineSession } from "./session";
import { dependencyReceipts } from "./sync-ledger";
import { fetchSyncTransport, type SyncTransport } from "./sync-transport";

async function pull(
  transport: SyncTransport,
  replica: OfflineReplicaView,
  receipt?: DomainCommandReceipt,
): Promise<boolean> {
  if (replica.grant !== readOfflineGrant()) return false;
  const { collectionId, revision, syncEpoch } = replica.snapshot.cursor;
  const query = new URLSearchParams({
    collectionId,
    revision: String(revision),
    version: String(COLLECTION_PULL_VERSION),
  });
  if (syncEpoch) query.set("syncEpoch", syncEpoch);
  const response = await transport.pull(query);
  if (!response.ok) return false;
  const changes = (await response.json()) as CollectionPull | null;
  if (!changes || typeof changes !== "object") return false;
  return commitOfflinePull(replica, changes, receipt);
}

function reseed(transport: SyncTransport, replica: OfflineReplicaView): Promise<boolean> {
  return withoutOfflineEditors(async () => {
    if (replica.grant !== readOfflineGrant()) return false;
    const { collectionId, syncEpoch } = replica.snapshot.cursor;
    const pending = replica.sync.pending.flatMap(
      (entry) => uploadPayload(replica.sync, entry) ?? [],
    );
    const response = await transport.postSnapshot(replica.snapshot.collection.userId, {
      collectionId,
      syncEpoch,
      pending,
    });
    if (!response.ok) return false;
    const recovery = (await response.json()) as CollectionReseed;
    return commitOfflineReseed(
      replica,
      recovery,
      response.headers.get(OFFLINE_NOTE_EDIT_HEADER) === "1",
      new Set(pending.map(({ operationId }) => operationId)),
    );
  });
}

function uploadPort(transport: SyncTransport, replica: OfflineReplicaView): UploadPort {
  const userId = replica.snapshot.collection.userId;
  return {
    transport,
    userId,
    cursor: replica.snapshot.cursor,
    grantCurrent: () => replica.grant === readOfflineGrant(),
    pendingMedia: async (assetId) => (await readOfflinePendingMedia([assetId])).get(assetId),
    hold: (operationId, problem) => holdOfflineChange(replica.generation, operationId, problem),
    pull: (receipt) => pull(transport, replica, receipt),
    async stillBlocked(entryId) {
      const current = await readOfflineReplica(userId);
      const entry = current?.sync.pending.find(({ id }) => id === entryId);
      return Boolean(current && entry && dependencyReceipts(current.sync, entry) === null);
    },
  };
}

async function exchange(
  transport: SyncTransport,
  initial: OfflineReplicaView,
  userId: string,
): Promise<boolean> {
  // Read-only replicas also pull. Never upload through a known gap.
  if (!(await pull(transport, initial))) return false;
  if (!initial.writesAllowed) return true;
  const attempted = new Set<string>();
  for (;;) {
    const current = await readOfflineReplica(userId);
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
    if (!(await uploadPendingChange(current.sync, next, uploadPort(transport, current))))
      return false;
  }
}

async function sync(
  grant: string,
  expectedUserId: string | undefined,
  transport: SyncTransport,
): Promise<boolean> {
  const initial = await readOfflineReplica(expectedUserId);
  if (!initial || initial.grant !== grant) return false;
  const userId = initial.snapshot.collection.userId;
  if ((await checkOfflineSession({ grant, userId })) !== "active") return false;
  const exchanged = !initial.sync.needsReseed && (await exchange(transport, initial, userId));
  const stale = await readOfflineReplica(userId);
  if (stale?.generation !== initial.generation) return false;
  if (!stale.sync.needsReseed) return exchanged;
  if (!(await reseed(transport, stale))) return false;
  // At most one reseed per sync attempt. If the Instance changes again, leave it retryable.
  const refreshed = await readOfflineReplica(userId);
  return Boolean(
    refreshed &&
      refreshed.grant === grant &&
      !refreshed.sync.needsReseed &&
      (await exchange(transport, refreshed, userId)),
  );
}

export function withOfflineSyncLock<T>(run: () => Promise<T>): Promise<T> {
  return navigator.locks ? navigator.locks.request("openstudy-collection-sync", run) : run();
}

// Serialize writes across tabs: a rejected upload must not become eligible for
// resolution while another tab is still uploading that same operation.
let activeSync: { grant: string; pass: Promise<boolean> } | undefined;
export async function syncOfflineCollection(
  userId?: string,
  options?: { readonly afterCurrent?: boolean },
): Promise<boolean> {
  const grant = readOfflineGrant();
  if (!grant) return false;
  // A save or explicit retry may come after the active pass has read the queue.
  if (activeSync && (options?.afterCurrent || activeSync.grant !== grant)) await activeSync.pass;
  if (grant !== readOfflineGrant()) return false;
  activeSync ??= {
    grant,
    pass: withOfflineSyncLock(() => sync(grant, userId, fetchSyncTransport))
      .catch(() => false) // Transport or storage failures leave work queued.
      .finally(() => {
        activeSync = undefined;
      }),
  };
  return activeSync.pass;
}
