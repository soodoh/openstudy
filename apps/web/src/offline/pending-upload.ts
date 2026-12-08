import {
  type CollectionCursor,
  type DomainCommandErrorCode,
  type DomainCommandReceipt,
  isSupportedPendingChange,
  type MediaAsset,
  OFFLINE_DECK_CHANGE_VERSION,
  OFFLINE_MEDIA_UPLOAD_VERSION,
  OFFLINE_NOTE_AUTHOR_VERSION,
  OFFLINE_NOTE_CHANGE_VERSION,
  OFFLINE_NOTE_EDIT_VERSION,
  OFFLINE_RATING_VERSION,
  OFFLINE_REVIEW_UNDO_VERSION,
  OFFLINE_STUDY_SETTINGS_VERSION,
  OFFLINE_TRASH_VERSION,
  type PendingMediaUpload,
  type SupportedPendingChange,
} from "@openstudy/domain";
import { pendingVersionTraits } from "./pending-versions";
import {
  dependencyReceipts,
  type OfflinePendingChange,
  type OfflineSyncLedger,
  type PendingChangeProblem,
} from "./sync-ledger";
import type { SyncTransport } from "./sync-transport";

/** The replica effects one upload may cause. Built by the sync loop over the current replica. */
export interface UploadPort {
  readonly transport: SyncTransport;
  /** The User the upload is for; the Instance checks it against the session. */
  readonly userId: string;
  readonly cursor: Pick<CollectionCursor, "collectionId" | "syncEpoch">;
  /** False once the offline grant changed: the upload must not write or continue. */
  grantCurrent(): boolean;
  /** The saved bytes of a Media Asset attached on this device. */
  pendingMedia(assetId: string): Promise<Blob | undefined>;
  /** Holds the Pending Change in Sync Hub. */
  hold(operationId: string, problem: PendingChangeProblem): Promise<void>;
  /** Pulls canonical changes, verifying the receipt when given. False stops this sync pass. */
  pull(receipt?: DomainCommandReceipt): Promise<boolean>;
  /** After a pull: whether this entry still waits on a prerequisite. */
  stillBlocked(entryId: string): Promise<boolean>;
}

/** The upload payload, carrying verified prerequisite receipts; null while one is unverified. */
export function uploadPayload(
  ledger: OfflineSyncLedger,
  pending: OfflinePendingChange,
): SupportedPendingChange | null {
  const { edit } = pending;
  if (!isSupportedPendingChange(edit)) return null;
  const requires = dependencyReceipts(ledger, pending);
  if (!requires) return null;
  // Verified dependency receipts determine the same immutable payload for upload and recovery.
  return pendingVersionTraits(edit).withDependencies(edit, requires);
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
  port: UploadPort,
  edit: PendingMediaUpload,
  hold: (message: string) => Promise<void>,
): Promise<boolean> {
  const asset = edit.command.payload;
  const blob = await port.pendingMedia(asset.id);
  if (!blob) {
    if (!port.grantCurrent()) return false;
    await hold("The attached file is no longer saved on this device.");
    return true;
  }
  if (!port.grantCurrent()) return false;
  const response = await port.transport.postMedia(port.userId, edit, blob);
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
  return port.pull(receipt);
}

/**
 * Uploads one Pending Change and records what the Instance answered: verified (pull the
 * receipt), held or in conflict in Sync Hub, or left queued. Returns false to stop this sync
 * pass (retry later), true to continue with the next change. A transport failure or an
 * unreadable answer rejects.
 */
export async function uploadPendingChange(
  ledger: OfflineSyncLedger,
  pending: OfflinePendingChange,
  port: UploadPort,
): Promise<boolean> {
  const { edit } = pending;
  const hold = (message: string, revision?: number, rejectedResolution = false) =>
    port.hold(edit.operationId, {
      kind: revision === undefined ? "held" : "conflict",
      message,
      revision,
      rejectedResolution,
    });
  const { collectionId, syncEpoch } = port.cursor;
  if (
    !isSupportedPendingChange(edit) ||
    edit.collectionId !== collectionId ||
    edit.syncEpoch !== syncEpoch
  ) {
    await hold("This Pending Change cannot be replayed by this version of OpenStudy.");
    return true;
  }
  const payload = uploadPayload(ledger, pending);
  if (!payload) return true;
  if (!port.grantCurrent()) return false;
  if (payload.version === OFFLINE_MEDIA_UPLOAD_VERSION) return uploadMedia(port, payload, hold);
  const response = await port.transport.postChange(port.userId, payload);
  if (!response.ok) {
    if (![400, 403, 404, 409, 422].includes(response.status)) return false;
    const { code, currentRevision, error } = (await response.json()) as {
      code?: DomainCommandErrorCode;
      error?: string;
      currentRevision?: number;
    };
    if (
      (edit.version === OFFLINE_RATING_VERSION || edit.version === OFFLINE_REVIEW_UNDO_VERSION) &&
      (code === "OFFLINE_REVIEW_CONFLICT" || code === "ENTITY_ALREADY_EXISTS") &&
      currentRevision !== undefined
    ) {
      await hold(
        code === "ENTITY_ALREADY_EXISTS"
          ? "A Review with this ID already exists, but the Instance could not verify its receipt."
          : (error ?? "The Instance could not replay this Review change."),
        currentRevision,
      );
      return port.pull();
    }
    if (
      code === "OFFLINE_SETTINGS_CONFLICT" &&
      edit.version === OFFLINE_STUDY_SETTINGS_VERSION &&
      currentRevision !== undefined
    ) {
      await hold(
        `${error ?? "These settings changed on the Instance."} Your attempted settings were kept.`,
        currentRevision,
      );
      return port.pull();
    }
    if (
      code === "OFFLINE_TRASH_CONFLICT" &&
      edit.version === OFFLINE_TRASH_VERSION &&
      currentRevision !== undefined
    ) {
      // Kept for resolution; a purged entity stays deleted once the pull removes it.
      await hold(error ?? "The Instance could not apply this Trash change.", currentRevision);
      return port.pull();
    }
    if (code === "OFFLINE_NOTE_CONFLICT" && currentRevision !== undefined) {
      await hold(
        edit.version === OFFLINE_NOTE_AUTHOR_VERSION
          ? "The Note or its Card generation inputs changed on the Instance. The entire attempted change was kept."
          : "The Note changed on the Instance. Compare the values before resolving.",
        currentRevision,
      );
      // Resolution must not offer a write against an older value than the one rejected.
      return port.pull();
    }
    if (
      edit.version === OFFLINE_DECK_CHANGE_VERSION &&
      code === "OFFLINE_DECK_CONFLICT" &&
      currentRevision !== undefined
    ) {
      await hold(
        `${error ?? "This Deck changed on the Instance."} The whole Deck change was kept for resolution.`,
        currentRevision,
      );
      return port.pull();
    }
    if (edit.version === OFFLINE_DECK_CHANGE_VERSION && code === "ENTITY_ALREADY_EXISTS") {
      await hold(
        "A Deck with this ID already exists, but the Instance could not verify this change's receipt.",
      );
      return true;
    }
    if (
      code === "INVARIANT_VIOLATION" &&
      currentRevision !== undefined &&
      edit.version === OFFLINE_NOTE_CHANGE_VERSION &&
      edit.command.payload.resolution
    ) {
      await hold(
        "This resolution is not valid. Try a different merged edit or keep the Instance value.",
        currentRevision,
        true,
      );
      return port.pull();
    }
    if (code === "OFFLINE_DEPENDENCY_UNVERIFIED" && edit.version === OFFLINE_NOTE_AUTHOR_VERSION) {
      // Cleanup may have collected a verified upload. The pull removes it, and its saved bytes are
      // queued again ahead of this change; anything else stays held.
      if (!(await port.pull())) return false;
      if (await port.stillBlocked(pending.id)) return true;
    }
    if (code === "STALE_BASE_REVISION") {
      // A new boundary could have arrived between pull and upload. Recover its receipts
      // before concluding this was a stale edit rather than an already-accepted retry.
      if (!(await port.pull())) return false;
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
    (edit.version === OFFLINE_NOTE_EDIT_VERSION &&
      receipt.resultingRevision !== edit.baseRevision + 1)
  )
    return false;
  return port.pull(receipt);
}
