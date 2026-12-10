import {
  type CollectionCursor,
  type DomainCommandReceipt,
  isSupportedPendingChange,
  OFFLINE_MEDIA_UPLOAD_VERSION,
  type SupportedPendingChange,
} from "@openstudy/domain";
import { type PendingKind, pendingKind } from "./pending-kinds";
import { conflict, held, heldProblem } from "./pending-kinds/shared";
import type { UploadOutcome, UploadRejection } from "./pending-kinds/types";
import {
  dependencyReceipts,
  type OfflinePendingChange,
  type OfflineSyncLedger,
  type PendingChangeProblem,
} from "./sync-ledger";
import type { SyncTransport } from "./sync-transport";

/** The requests one upload sends; the sync loop's pulls use the rest of `SyncTransport`. */
export type UploadTransport = Pick<SyncTransport, "postChange" | "postMedia">;

/** The replica effects one upload may cause. Built by the sync loop over the current replica. */
export interface UploadPort {
  readonly transport: UploadTransport;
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
  return pendingKind(edit).withDependencies(edit, requires);
}

interface UploadRoute {
  /** Statuses that hold the change in Sync Hub; any other error status retries later. */
  readonly holds: ReadonlySet<number>;
  /** Whether a hold answer carries a domain error to read. */
  readonly readsRejection: boolean;
  /** Whether the receipt must match the saved checkpoint (an upload reads none). */
  readonly checksBaseRevision: boolean;
}

/**
 * The upload status contract (docs/web-runtime/offline-pending-changes.md). Session, transport,
 * and Instance failures (`503` while not ready or restoring) leave the change queued for a later
 * retry.
 */
const routes = {
  change: {
    holds: new Set([400, 403, 404, 409, 422]),
    readsRejection: true,
    checksBaseRevision: true,
  },
  media: {
    holds: new Set([400, 409, 413, 415, 422]),
    readsRejection: false,
    checksBaseRevision: false,
  },
} as const satisfies Record<PendingKind<SupportedPendingChange>["route"], UploadRoute>;

/** The rules every kind shares, after its own. */
function sharedRejection({ code, error, currentRevision }: UploadRejection): UploadOutcome {
  if (code === "OFFLINE_NOTE_CONFLICT" && currentRevision !== undefined)
    // Resolution must not offer a write against an older value than the one rejected.
    return conflict(
      "The Note changed on the Instance. Compare the values before resolving.",
      currentRevision,
    );
  if (code === "STALE_BASE_REVISION") {
    // A new boundary could have arrived between pull and upload. Recover its receipts
    // before concluding this was a stale edit rather than an already-accepted retry.
    return {
      kind: "pull-then-hold",
      problem: heldProblem(
        "The saved checkpoint is no longer valid. This Pending Change remains on this device.",
      ),
    };
  }
  return held(
    code === "OFFLINE_DEPENDENCY_UNVERIFIED"
      ? (error ?? "A required Pending Change has not been verified.")
      : "The Instance could not apply this Pending Change.",
  );
}

async function settle(
  outcome: UploadOutcome,
  rejection: UploadRejection,
  entry: OfflinePendingChange,
  port: UploadPort,
): Promise<boolean> {
  const hold = (problem: PendingChangeProblem) => port.hold(entry.edit.operationId, problem);
  switch (outcome.kind) {
    case "hold":
      await hold(outcome.problem);
      return true;
    case "conflict":
      await hold(outcome.problem);
      return port.pull();
    case "pull-then-hold":
      if (!(await port.pull())) return false;
      await hold(outcome.problem);
      return true;
    case "pull-then-recheck":
      if (!(await port.pull())) return false;
      if (await port.stillBlocked(entry.id)) return true;
      return settle(sharedRejection(rejection), rejection, entry, port);
    default: {
      const exhaustive: never = outcome;
      return exhaustive;
    }
  }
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
  const { collectionId, syncEpoch } = port.cursor;
  if (
    !isSupportedPendingChange(edit) ||
    edit.collectionId !== collectionId ||
    edit.syncEpoch !== syncEpoch
  ) {
    await port.hold(
      edit.operationId,
      heldProblem("This Pending Change cannot be replayed by this version of OpenStudy."),
    );
    return true;
  }
  const payload = uploadPayload(ledger, pending);
  if (!payload) return true;
  if (!port.grantCurrent()) return false;
  const kind = pendingKind(payload);
  const route = routes[kind.route];
  let response: Response;
  if (payload.version === OFFLINE_MEDIA_UPLOAD_VERSION) {
    const blob = await port.pendingMedia(payload.command.payload.id);
    if (!blob) {
      if (!port.grantCurrent()) return false;
      await port.hold(
        edit.operationId,
        heldProblem("The attached file is no longer saved on this device."),
      );
      return true;
    }
    if (!port.grantCurrent()) return false;
    response = await port.transport.postMedia(port.userId, payload, blob);
  } else {
    response = await port.transport.postChange(port.userId, payload);
  }
  if (!response.ok) {
    if (!route.holds.has(response.status)) return false;
    const { status } = response;
    let rejection: UploadRejection = { status };
    if (route.readsRejection) {
      // An answer without a body object rejects, like any unreadable answer.
      const { code, error, currentRevision } = (await response.json()) as Omit<
        UploadRejection,
        "status"
      >;
      rejection = { status, code, error, currentRevision };
    }
    const outcome = kind.rejection?.(payload, rejection) ?? sharedRejection(rejection);
    return settle(outcome, rejection, pending, port);
  }
  const answer = (await response.json()) as { readonly receipt?: DomainCommandReceipt };
  const { receipt } = answer;
  if (
    receipt?.operationId !== edit.operationId ||
    receipt.collectionId !== edit.collectionId ||
    receipt.commandType !== payload.command.type ||
    !Number.isSafeInteger(receipt.resultingRevision) ||
    (route.checksBaseRevision &&
      (receipt.baseRevision !== edit.baseRevision ||
        receipt.resultingRevision <= edit.baseRevision)) ||
    kind.acceptsReceipt?.(payload, receipt, answer) === false
  )
    return false;
  return port.pull(receipt);
}
