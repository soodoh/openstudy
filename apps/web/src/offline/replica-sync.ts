import {
  type CollectionPull,
  type DomainCommandReceipt,
  isSupportedPendingNoteEdit,
} from "@openstudy/domain";
import {
  commitOfflinePull,
  holdOfflineEdit,
  type OfflineReplicaView,
  readOfflineReplica,
} from "./replica";

const syncPath = "/api/collection/sync";

function requestOptions(): RequestInit {
  return { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15_000) };
}

async function pull(replica: OfflineReplicaView, receipt?: DomainCommandReceipt): Promise<boolean> {
  const { collectionId, revision, syncEpoch } = replica.snapshot.cursor;
  const query = new URLSearchParams({ collectionId, revision: String(revision) });
  if (syncEpoch) query.set("syncEpoch", syncEpoch);
  const response = await fetch(`${syncPath}?${query}`, requestOptions());
  if (!response.ok) return false;
  const changes = (await response.json()) as CollectionPull | null;
  if (!changes || typeof changes !== "object") return false;
  return commitOfflinePull(replica, changes, receipt);
}

async function sync(userId?: string): Promise<void> {
  const initial = await readOfflineReplica(userId);
  if (!initial || initial.sync.needsReseed || !navigator.onLine) return;
  // Read-only replicas also pull. Never upload through a known gap or rebase a saved command.
  if (!(await pull(initial)) || !initial.writesAllowed) return;
  const current = await readOfflineReplica(userId);
  if (!current || current.generation !== initial.generation || current.sync.needsReseed) return;
  const pending = current.sync.pending;
  if (!pending || pending.held) return;
  const { edit } = pending;
  if (
    !isSupportedPendingNoteEdit(edit) ||
    edit.collectionId !== current.snapshot.cursor.collectionId ||
    edit.syncEpoch !== current.snapshot.cursor.syncEpoch
  ) {
    await holdOfflineEdit(
      current,
      "This Pending Change cannot be replayed by this version of OpenStudy.",
    );
    return;
  }
  const response = await fetch(syncPath, {
    ...requestOptions(),
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(edit),
  });
  if (!response.ok) {
    if ([400, 403, 404, 409, 422].includes(response.status)) {
      const { code } = (await response.json()) as { code?: string };
      await holdOfflineEdit(
        current,
        code === "STALE_BASE_REVISION"
          ? "The Collection has changed since this edit was saved."
          : "The Instance could not apply this Pending Change.",
      );
    }
    return;
  }
  const { receipt } = (await response.json()) as { receipt?: DomainCommandReceipt };
  if (
    receipt?.operationId !== edit.operationId ||
    receipt.collectionId !== edit.collectionId ||
    receipt.baseRevision !== edit.baseRevision ||
    receipt.commandType !== edit.command.type ||
    receipt.resultingRevision !== edit.baseRevision + 1
  )
    return;
  await pull(current, receipt);
}

// Concurrent tabs may still send the same operation; SQLite's receipt makes that safe.
let activeSync: Promise<void> | undefined;
export function syncOfflineCollection(userId?: string): Promise<void> {
  activeSync ??= sync(userId)
    .catch(() => {
      // A transport or IndexedDB failure leaves the Pending Change queued for another attempt.
    })
    .finally(() => {
      activeSync = undefined;
    });
  return activeSync;
}
