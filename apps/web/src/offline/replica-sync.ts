import {
  COLLECTION_PULL_VERSION,
  type CollectionPull,
  type CollectionReseed,
  type DomainCommandErrorCode,
  type DomainCommandReceipt,
  isSupportedPendingChange,
  type MediaAsset,
  OFFLINE_MEDIA_UPLOAD_VERSION,
  OFFLINE_NOTE_EDIT_HEADER,
  OFFLINE_SYNC_USER_HEADER,
  type PendingMediaUpload,
  type SupportedPendingChange,
} from "@openstudy/domain";
import { withoutOfflineEditors } from "./editor-lock";
import { readOfflineGrant } from "./identity";
import {
  commitOfflinePull,
  commitOfflineReseed,
  holdOfflineChange,
  type OfflineReplicaView,
  readOfflinePendingMedia,
  readOfflineReplica,
} from "./replica";
import { checkOfflineSession } from "./session";
import {
  dependencyReceipts,
  type OfflinePendingChange,
  type OfflineSyncLedger,
} from "./sync-ledger";

const syncPath = "/api/collection/sync";

function requestOptions(): RequestInit {
  return { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15_000) };
}

async function pull(replica: OfflineReplicaView, receipt?: DomainCommandReceipt): Promise<boolean> {
  if (replica.grant !== readOfflineGrant()) return false;
  const { collectionId, revision, syncEpoch } = replica.snapshot.cursor;
  const query = new URLSearchParams({
    collectionId,
    revision: String(revision),
    version: String(COLLECTION_PULL_VERSION),
  });
  if (syncEpoch) query.set("syncEpoch", syncEpoch);
  const response = await fetch(`${syncPath}?${query}`, requestOptions());
  if (!response.ok) return false;
  const changes = (await response.json()) as CollectionPull | null;
  if (!changes || typeof changes !== "object") return false;
  return commitOfflinePull(replica, changes, receipt);
}

function uploadPayload(
  ledger: OfflineSyncLedger,
  pending: OfflinePendingChange,
): SupportedPendingChange | null {
  const { edit } = pending;
  if (!isSupportedPendingChange(edit)) return null;
  const requires = dependencyReceipts(ledger, pending);
  if (!requires) return null;
  // Verified dependency receipts determine the same immutable payload for upload and recovery.
  switch (edit.version) {
    case 1:
    case 5:
    case 9:
      return edit;
    case 4:
      return {
        ...edit,
        command: { ...edit.command, payload: { ...edit.command.payload, dependsOn: requires } },
      };
    case 3:
      return {
        ...edit,
        command: { ...edit.command, payload: { ...edit.command.payload, dependsOn: requires } },
      };
    case 2:
      return {
        ...edit,
        command: { ...edit.command, payload: { ...edit.command.payload, dependsOn: requires } },
      };
    case 6:
      return {
        ...edit,
        command: { ...edit.command, payload: { ...edit.command.payload, dependsOn: requires } },
      };
    case 7:
      return {
        ...edit,
        command: { ...edit.command, payload: { ...edit.command.payload, dependsOn: requires } },
      };
    case 8:
      return {
        ...edit,
        command: { ...edit.command, payload: { ...edit.command.payload, dependsOn: requires } },
      };
    default: {
      const exhaustive: never = edit;
      return exhaustive;
    }
  }
}

function post(replica: OfflineReplicaView, path: string, body: object): Promise<Response> {
  return fetch(path, {
    ...requestOptions(),
    method: "POST",
    headers: {
      "content-type": "application/json",
      [OFFLINE_SYNC_USER_HEADER]: replica.snapshot.collection.userId,
    },
    body: JSON.stringify(body),
  });
}

function reseed(replica: OfflineReplicaView): Promise<boolean> {
  return withoutOfflineEditors(async () => {
    if (replica.grant !== readOfflineGrant()) return false;
    const { collectionId, syncEpoch } = replica.snapshot.cursor;
    const pending = replica.sync.pending.flatMap(
      (entry) => uploadPayload(replica.sync, entry) ?? [],
    );
    const response = await post(replica, "/api/collection/snapshot", {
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

const uploadProblems: Partial<Record<number, string>> = {
  400: "The Instance rejected this file. It remains on this device.",
  409: "A different file already uses this Media Asset ID. It remains on this device.",
  413: "This file is larger than the Instance accepts. It remains on this device.",
  415: "The Instance does not accept this file type. It remains on this device.",
  422: "The uploaded bytes did not match the file saved on this device. Try syncing again.",
};

/** Sends saved bytes with their immutable upload; the receipt must describe exactly that file. */
async function uploadMedia(
  replica: OfflineReplicaView,
  edit: PendingMediaUpload,
  hold: (message: string) => Promise<void>,
): Promise<boolean> {
  const asset = edit.command.payload;
  const blob = (await readOfflinePendingMedia([asset.id])).get(asset.id);
  if (!blob) {
    if (replica.grant !== readOfflineGrant()) return false;
    await hold("The attached file is no longer saved on this device.");
    return true;
  }
  const form = new FormData();
  form.set("change", JSON.stringify(edit));
  form.set("file", blob, asset.originalFilename);
  if (replica.grant !== readOfflineGrant()) return false;
  const response = await fetch(`${syncPath}/media`, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(120_000),
    method: "POST",
    headers: { [OFFLINE_SYNC_USER_HEADER]: replica.snapshot.collection.userId },
    body: form,
  });
  if (!response.ok) {
    const problem = uploadProblems[response.status];
    // Session, transport, and Instance failures leave the upload queued for a later retry.
    if (!problem) return false;
    await hold(problem);
    return true;
  }
  const { receipt, mediaAsset } = (await response.json()) as {
    receipt?: DomainCommandReceipt;
    mediaAsset?: MediaAsset;
  };
  if (
    receipt?.operationId !== edit.operationId ||
    receipt.collectionId !== edit.collectionId ||
    receipt.commandType !== "media_asset.create" ||
    !Number.isSafeInteger(receipt.resultingRevision) ||
    mediaAsset?.id !== asset.id ||
    mediaAsset.sha256 !== asset.sha256 ||
    mediaAsset.byteSize !== asset.byteSize ||
    mediaAsset.mimeType !== asset.mimeType
  )
    return false;
  return pull(replica, receipt);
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
    !isSupportedPendingChange(edit) ||
    edit.collectionId !== collectionId ||
    edit.syncEpoch !== syncEpoch
  ) {
    await hold("This Pending Change cannot be replayed by this version of OpenStudy.");
    return true;
  }
  const payload = uploadPayload(replica.sync, pending);
  if (!payload) return true;
  if (replica.grant !== readOfflineGrant()) return false;
  if (payload.version === OFFLINE_MEDIA_UPLOAD_VERSION) return uploadMedia(replica, payload, hold);
  const response = await post(replica, syncPath, payload);
  if (!response.ok) {
    if (![400, 403, 404, 409, 422].includes(response.status)) return false;
    const { code, currentRevision, error } = (await response.json()) as {
      code?: DomainCommandErrorCode;
      error?: string;
      currentRevision?: number;
    };
    if (
      (edit.version === 4 || edit.version === 5) &&
      (code === "OFFLINE_REVIEW_CONFLICT" || code === "ENTITY_ALREADY_EXISTS") &&
      currentRevision !== undefined
    ) {
      await hold(
        code === "ENTITY_ALREADY_EXISTS"
          ? "A Review with this ID already exists, but the Instance could not verify its receipt."
          : (error ?? "The Instance could not replay this Review change."),
        currentRevision,
      );
      return pull(replica);
    }
    if (
      code === "OFFLINE_SETTINGS_CONFLICT" &&
      edit.version === 8 &&
      currentRevision !== undefined
    ) {
      await hold(
        `${error ?? "These settings changed on the Instance."} Your attempted settings were kept.`,
        currentRevision,
      );
      return pull(replica);
    }
    if (code === "OFFLINE_TRASH_CONFLICT" && currentRevision !== undefined) {
      // Kept for resolution; a purged entity stays deleted once the pull removes it.
      await hold(error ?? "The Instance could not apply this Trash change.", currentRevision);
      return pull(replica);
    }
    if (code === "OFFLINE_NOTE_CONFLICT" && currentRevision !== undefined) {
      await hold(
        edit.version === 3
          ? "The Note or its Card generation inputs changed on the Instance. The entire attempted change was kept."
          : "The Note changed on the Instance. Compare the values before resolving.",
        currentRevision,
      );
      // Resolution must not offer a write against an older value than the one rejected.
      return pull(replica);
    }
    if (edit.version === 7 && code === "OFFLINE_DECK_CONFLICT" && currentRevision !== undefined) {
      await hold(
        `${error ?? "This Deck changed on the Instance."} The whole Deck change was kept for resolution.`,
        currentRevision,
      );
      return pull(replica);
    }
    if (edit.version === 7 && code === "ENTITY_ALREADY_EXISTS") {
      await hold(
        "A Deck with this ID already exists, but the Instance could not verify this change's receipt.",
      );
      return true;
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
    if (code === "OFFLINE_DEPENDENCY_UNVERIFIED" && edit.version === 3) {
      // Cleanup may have collected a verified upload. The pull removes it, and its saved bytes are
      // queued again ahead of this change; anything else stays held.
      if (!(await pull(replica))) return false;
      const current = await readOfflineReplica(replica.snapshot.collection.userId);
      const entry = current?.sync.pending.find(({ id }) => id === pending.id);
      if (current && entry && dependencyReceipts(current.sync, entry) === null) return true;
    }
    if (code === "STALE_BASE_REVISION") {
      // A new boundary could have arrived between pull and upload. Recover its receipts
      // before concluding this was a stale edit rather than an already-accepted retry.
      if (!(await pull(replica))) return false;
      await hold(
        "The saved checkpoint is no longer valid. This Pending Change remains on this device.",
      );
      return true;
    }
    await hold(
      code === "OFFLINE_DEPENDENCY_UNVERIFIED"
        ? (error ?? "A required Pending Change has not been verified.")
        : "The Instance could not apply this Pending Change.",
    );
    return true;
  }
  const { receipt } = (await response.json()) as { receipt?: DomainCommandReceipt };
  if (
    receipt?.operationId !== edit.operationId ||
    receipt.collectionId !== edit.collectionId ||
    receipt.baseRevision !== edit.baseRevision ||
    receipt.commandType !== payload.command.type ||
    !Number.isSafeInteger(receipt.resultingRevision) ||
    receipt.resultingRevision <= edit.baseRevision ||
    (edit.version === 1 && receipt.resultingRevision !== edit.baseRevision + 1)
  )
    return false;
  return pull(replica, receipt);
}

async function exchange(initial: OfflineReplicaView, userId: string): Promise<boolean> {
  // Read-only replicas also pull. Never upload through a known gap.
  if (!(await pull(initial))) return false;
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
    if (!(await upload(current, next))) return false;
  }
}

async function sync(grant: string, expectedUserId?: string): Promise<boolean> {
  const initial = await readOfflineReplica(expectedUserId);
  if (!initial || initial.grant !== grant) return false;
  const userId = initial.snapshot.collection.userId;
  if ((await checkOfflineSession({ grant, userId })) !== "active") return false;
  const exchanged = !initial.sync.needsReseed && (await exchange(initial, userId));
  const stale = await readOfflineReplica(userId);
  if (stale?.generation !== initial.generation) return false;
  if (!stale.sync.needsReseed) return exchanged;
  if (!(await reseed(stale))) return false;
  // At most one reseed per sync attempt. If the Instance changes again, leave it retryable.
  const refreshed = await readOfflineReplica(userId);
  return Boolean(
    refreshed &&
      refreshed.grant === grant &&
      !refreshed.sync.needsReseed &&
      (await exchange(refreshed, userId)),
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
    pass: withOfflineSyncLock(() => sync(grant, userId))
      .catch(() => false) // Transport or storage failures leave work queued.
      .finally(() => {
        activeSync = undefined;
      }),
  };
  return activeSync.pass;
}
