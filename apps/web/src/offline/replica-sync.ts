import {
  type CollectionPull,
  type DomainCommandErrorCode,
  type DomainCommandReceipt,
  isSupportedPendingNoteChange,
} from "@openstudy/domain";
import {
  commitOfflinePull,
  holdOfflineChange,
  type OfflineReplicaView,
  readOfflineReplica,
} from "./replica";
import { dependencyReceipts, type OfflinePendingChange } from "./sync-ledger";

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

async function upload(
  replica: OfflineReplicaView,
  pending: OfflinePendingChange,
): Promise<boolean> {
  const { edit } = pending;
  const hold = (message: string, revision?: number, rejectedResolution = false) =>
    holdOfflineChange(replica.generation, edit.operationId, {
      kind: revision === undefined ? "held" : "conflict",
      message,
      revision,
      rejectedResolution,
    });
  const { collectionId, syncEpoch } = replica.snapshot.cursor;
  if (
    !isSupportedPendingNoteChange(edit) ||
    edit.collectionId !== collectionId ||
    edit.syncEpoch !== syncEpoch
  ) {
    await hold("This Pending Change cannot be replayed by this version of OpenStudy.");
    return true;
  }
  const requires = dependencyReceipts(replica.sync, pending);
  if (!requires) return true;
  // A dependency's confirmed receipt is immutable, so the same operation always retries the same payload.
  const command =
    edit.version === 2
      ? { ...edit.command, payload: { ...edit.command.payload, dependsOn: requires } }
      : edit.command;
  const response = await fetch(syncPath, {
    ...requestOptions(),
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...edit, command }),
  });
  if (!response.ok) {
    if (![400, 403, 404, 409, 422].includes(response.status)) return false;
    const { code, currentRevision } = (await response.json()) as {
      code?: DomainCommandErrorCode;
      currentRevision?: number;
    };
    if (code === "OFFLINE_NOTE_CONFLICT" && currentRevision !== undefined) {
      await hold(
        "The Note changed on the Instance. Compare the values before resolving.",
        currentRevision,
      );
      // Resolution must not offer a write against an older value than the one rejected.
      return pull(replica);
    }
    if (
      code === "INVARIANT_VIOLATION" &&
      currentRevision !== undefined &&
      edit.version === 2 &&
      edit.command.payload.resolution
    ) {
      await hold(
        "This resolution is not valid. Try a different merged edit or keep the Instance value.",
        currentRevision,
        true,
      );
      return pull(replica);
    }
    if (code === "STALE_BASE_REVISION") {
      await hold(
        "The saved checkpoint is no longer valid. This Pending Change remains on this device.",
      );
      return pull(replica);
    }
    await hold(
      code === "OFFLINE_DEPENDENCY_UNVERIFIED"
        ? "A required Pending Change has not been verified."
        : "The Instance could not apply this Pending Change.",
    );
    return true;
  }
  const { receipt } = (await response.json()) as { receipt?: DomainCommandReceipt };
  if (
    receipt?.operationId !== edit.operationId ||
    receipt.collectionId !== edit.collectionId ||
    receipt.baseRevision !== edit.baseRevision ||
    receipt.commandType !== command.type ||
    !Number.isSafeInteger(receipt.resultingRevision) ||
    receipt.resultingRevision <= edit.baseRevision ||
    (edit.version === 1 && receipt.resultingRevision !== edit.baseRevision + 1)
  )
    return false;
  return pull(replica, receipt);
}

async function sync(userId?: string): Promise<void> {
  const initial = await readOfflineReplica(userId);
  if (!initial || initial.sync.needsReseed || !navigator.onLine) return;
  // Read-only replicas also pull. Never upload through a known gap.
  if (!(await pull(initial)) || !initial.writesAllowed) return;
  const attempted = new Set<string>();
  for (;;) {
    const current = await readOfflineReplica(userId);
    if (!current || current.generation !== initial.generation || current.sync.needsReseed) return;
    const next = current.sync.pending.find(
      (entry) =>
        !entry.problem &&
        !attempted.has(entry.edit.operationId) &&
        dependencyReceipts(current.sync, entry) !== null,
    );
    if (!next) return;
    attempted.add(next.edit.operationId);
    if (!(await upload(current, next))) return;
  }
}

// Serialize writes across tabs: a rejected upload must not become eligible for
// resolution while another tab is still uploading that same operation.
let activeSync: Promise<void> | undefined;
export function syncOfflineCollection(userId?: string): Promise<void> {
  activeSync ??= (
    navigator.locks
      ? navigator.locks.request("openstudy-collection-sync", () => sync(userId))
      : sync(userId)
  )
    .catch(() => {
      // Transport or storage failures leave device work queued for another attempt.
    })
    .finally(() => {
      activeSync = undefined;
    });
  return activeSync;
}
