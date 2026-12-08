import {
  type CollectionReseed,
  type CollectionSnapshot,
  type DomainCommandReceipt,
  isSupportedPendingChange,
  OFFLINE_DECK_CHANGE_VERSION,
  OFFLINE_MEDIA_UPLOAD_VERSION,
  OFFLINE_NOTE_AUTHOR_VERSION,
  OFFLINE_NOTE_CHANGE_VERSION,
  OFFLINE_NOTE_EDIT_VERSION,
  OFFLINE_RATING_VERSION,
  OFFLINE_REVIEW_UNDO_VERSION,
  OFFLINE_STUDY_SETTINGS_VERSION,
  OFFLINE_TRASH_VERSION,
  type OfflineTrashChange,
  type PendingMediaUpload,
  type PendingNoteChange,
  type PendingNoteEdit,
  type SupportedPendingChange,
  type SupportedPendingNoteChange,
  type TodayReviewActivity,
} from "@openstudy/domain";
import type { ScheduleReviewResult } from "@openstudy/scheduler";
import type { OfflineTrashImpact } from "./offline-trash";
import { pendingKind } from "./pending-kinds";
import { editableNoteField } from "./pending-kinds/note";
import type { LocalUndoImpact } from "./review-undo";

export interface PendingChangeProblem {
  readonly kind: "conflict" | "held";
  readonly message: string;
  readonly revision?: number;
  readonly rejectedResolution?: boolean;
}

export interface OfflinePendingChange {
  /** Stable device-local dependency key, even if resolution issues a new operation ID. */
  readonly id: string;
  readonly edit: SupportedPendingChange;
  readonly localRating?: ScheduleReviewResult & { readonly noteId: string };
  readonly localUndo?: LocalUndoImpact;
  /** Rows an offline Trash change affected when saved; later changes to them depend on it. */
  readonly localTrash?: OfflineTrashImpact;
  readonly authoredAt?: number;
  /** Retained while a new operation attempts to resolve the conflict. */
  readonly original?: PendingNoteChange;
  readonly requires: readonly string[];
  readonly problem?: PendingChangeProblem;
  readonly releasesDependents: boolean;
}

export interface OfflineVerifiedChange {
  readonly id: string;
  readonly label: string;
  readonly receipt: DomainCommandReceipt;
  readonly releasesDependents: boolean;
  readonly previousHistory?: boolean;
  /** Today Summary inputs of a verified offline rating, so a later Undo can subtract it. */
  readonly review?: TodayReviewActivity;
  /** A verified upload's file, so it can be sent again if collected before its dependents. */
  readonly mediaUpload?: PendingMediaUpload["command"]["payload"];
}

export interface OfflineSyncLedger {
  readonly pending: readonly OfflinePendingChange[];
  readonly verified: readonly OfflineVerifiedChange[];
  readonly needsReseed?: boolean;
  readonly awaitingReviewReceipt?: true;
}

interface LegacyLedger {
  readonly pending?: { readonly edit: PendingNoteEdit; readonly held?: string };
  readonly verified?: DomainCommandReceipt;
  readonly needsReseed?: boolean;
}

export function readSyncLedger(
  saved: OfflineSyncLedger | LegacyLedger | undefined,
): OfflineSyncLedger {
  if (saved && Array.isArray(saved.pending) && Array.isArray(saved.verified)) {
    return saved as OfflineSyncLedger;
  }
  const old = saved as LegacyLedger | undefined;
  return {
    needsReseed: old?.needsReseed,
    pending: old?.pending
      ? [
          {
            id: old.pending.edit.operationId,
            edit: old.pending.edit,
            requires: [],
            releasesDependents: true,
            ...(old.pending.held ? { problem: { kind: "held", message: old.pending.held } } : {}),
          },
        ]
      : [],
    verified: old?.verified
      ? [
          {
            id: old.verified.operationId,
            label: "Edit Note field",
            receipt: old.verified,
            releasesDependents: true,
          },
        ]
      : [],
  };
}

export function pendingChangeLabel(edit: SupportedPendingChange): string {
  if (!isSupportedPendingChange(edit)) return "Unsupported Pending Change";
  return pendingKind(edit).label(edit);
}

export function dependencyReceipts(
  ledger: OfflineSyncLedger,
  pending: OfflinePendingChange,
): string[] | null {
  const operations: string[] = [];
  for (const id of pending.requires) {
    const confirmed = ledger.verified.find((entry) => entry.id === id && entry.releasesDependents);
    if (!confirmed) return null;
    operations.push(confirmed.receipt.operationId);
  }
  return operations;
}

export function recordVerified(
  ledger: OfflineSyncLedger,
  receipt: DomainCommandReceipt,
): OfflineSyncLedger {
  const entry = ledger.pending.find(({ edit }) => edit.operationId === receipt.operationId);
  if (!entry) return ledger;
  const pending = ledger.pending.filter(({ id }) => id !== entry.id);
  const stillRequired = new Set(pending.flatMap(({ requires }) => requires));
  const { edit } = entry;
  const verified: OfflineVerifiedChange[] = [
    {
      id: entry.id,
      label: pendingChangeLabel(edit),
      receipt,
      releasesDependents: entry.releasesDependents,
      ...(isSupportedPendingChange(edit)
        ? pendingKind(edit).verifiedRecord?.({ ...entry, edit })
        : {}),
    },
    ...ledger.verified,
  ].filter(({ id }, index) => index < 50 || stillRequired.has(id));
  return { ...ledger, pending, verified };
}

function editedField(edit: SupportedPendingNoteChange): string | undefined {
  switch (edit.version) {
    case OFFLINE_NOTE_EDIT_VERSION:
      return edit.command.payload.fieldName;
    case OFFLINE_NOTE_AUTHOR_VERSION:
      return undefined;
    case OFFLINE_NOTE_CHANGE_VERSION: {
      const { change } = edit.command.payload;
      switch (change.kind) {
        case "field":
          return change.fieldName;
        case "tags":
        case "trash":
          return undefined;
        default: {
          const exhaustive: never = change;
          return exhaustive;
        }
      }
    }
    default: {
      const exhaustive: never = edit;
      return exhaustive;
    }
  }
}

export const trashTargetLabel = {
  trash_card: "Card",
  trash_deck: "Deck",
  restore_note: "Note",
  restore_card: "Card",
  restore_deck: "Deck",
} as const satisfies Record<OfflineTrashChange["kind"], string>;

function trashTargetExists(snapshot: CollectionSnapshot, change: OfflineTrashChange): boolean {
  const rows = {
    Card: snapshot.cards,
    Deck: snapshot.decks,
    Note: snapshot.notes,
  }[trashTargetLabel[change.kind]];
  return rows.some(({ id }) => id === change.id);
}

const restoredHistoryMessage =
  "The Instance was restored from a backup, so it cannot confirm whether this change already ran or can be safely replayed. It remains on this device; make the change again if you still need it.";

/** Verify submitted changes against the new checkpoint; leave unsent same-epoch changes for upload validation. */
export function revalidateReseed(
  ledger: OfflineSyncLedger,
  { snapshot, sameInstanceHistory, verified, replayable }: CollectionReseed,
  requestedOperations: ReadonlySet<string>,
): OfflineSyncLedger {
  let updated = ledger;
  if (!sameInstanceHistory) {
    updated = {
      ...updated,
      verified: updated.verified.map((entry) => ({
        ...entry,
        previousHistory: true,
        releasesDependents: false,
      })),
    };
  }
  for (const receipt of verified) updated = recordVerified(updated, receipt);
  const safe = new Set(replayable);
  const notes = new Map(snapshot.notes.map((note) => [note.id, note]));
  const pending = updated.pending.map((entry): OfflinePendingChange => {
    const { edit } = entry;
    let message: string | undefined;
    if (!isSupportedPendingChange(edit) || edit.collectionId !== snapshot.collection.id) {
      message = "This Pending Change cannot be replayed by this version of OpenStudy.";
    } else if (
      edit.syncEpoch === snapshot.cursor.syncEpoch &&
      !requestedOperations.has(edit.operationId)
    ) {
      // A dependency-blocked edit may reference a Note or Card that isn't canonical yet.
      // Undo may also have been saved while recovery was in flight. Leave both for normal
      // upload validation: absence from the response is not a rejection of an unsent edit.
      return entry;
    } else {
      switch (edit.version) {
        case OFFLINE_TRASH_VERSION: {
          const { change } = edit.command.payload;
          if (!trashTargetExists(snapshot, change)) {
            // A purge is final, so this is a conflict to dismiss rather than work to retry.
            return {
              ...entry,
              problem: {
                kind: "conflict",
                revision: snapshot.cursor.revision,
                message: `This ${trashTargetLabel[change.kind]} was permanently deleted on the Instance.`,
              },
            };
          }
          break;
        }
        case OFFLINE_NOTE_EDIT_VERSION:
        case OFFLINE_NOTE_CHANGE_VERSION:
        case OFFLINE_NOTE_AUTHOR_VERSION: {
          const note = notes.get(edit.command.payload.id);
          const fieldName = editedField(edit);
          if (edit.version !== OFFLINE_NOTE_AUTHOR_VERSION && (!note || note.trashedAt !== null)) {
            message =
              "This Note is no longer available. Your Pending Change remains on this device.";
          } else if (
            note &&
            fieldName !== undefined &&
            editableNoteField(snapshot, note, fieldName) === undefined
          ) {
            message = "This Note field is no longer compatible with your Pending Change.";
          }
          break;
        }
        case OFFLINE_RATING_VERSION:
        case OFFLINE_REVIEW_UNDO_VERSION:
        case OFFLINE_DECK_CHANGE_VERSION:
        case OFFLINE_STUDY_SETTINGS_VERSION:
        case OFFLINE_MEDIA_UPLOAD_VERSION:
          break;
        default: {
          const exhaustive: never = edit;
          return exhaustive;
        }
      }
      const { syncEpoch } = snapshot.cursor;
      const current = edit.syncEpoch === syncEpoch;
      if (!message && safe.has(edit.operationId) && syncEpoch && !current && !sameInstanceHistory) {
        // After a restore the Instance checks this change against current values on upload,
        // so it replays in the restored history. Its command payload is unchanged.
        return { ...entry, edit: { ...edit, syncEpoch } };
      }
      if (!message && (!safe.has(edit.operationId) || !current)) {
        message = sameInstanceHistory
          ? pendingKind(edit).unverifiedMessage
          : restoredHistoryMessage;
      }
    }
    return message ? { ...entry, problem: { kind: "held", message } } : entry;
  });
  return { ...updated, pending, needsReseed: false, awaitingReviewReceipt: undefined };
}

/** A discarded/replaced dependency cannot keep its old result in the local view. */
export function projectableChanges(
  ledger: OfflineSyncLedger,
  cleanOnly = false,
): OfflinePendingChange[] {
  const satisfied = ledger.verified.filter(({ releasesDependents }) => releasesDependents);
  const available = new Set(satisfied.map(({ id }) => id));
  const clean = new Set(available);
  const projected: OfflinePendingChange[] = [];
  for (const entry of ledger.pending) {
    if (entry.problem?.kind === "held" || !entry.requires.every((id) => available.has(id)))
      continue;
    const { edit } = entry;
    if (!isSupportedPendingChange(edit)) continue;
    // Until receipt verification the overlay still uses the original, not the proposed resolution.
    const compatible =
      !entry.problem && !entry.original && entry.requires.every((id) => clean.has(id));
    if (cleanOnly && !compatible) continue;
    if (!compatible && pendingKind(edit).projectsOnlyWhenClean(edit)) continue;
    projected.push(entry);
    available.add(entry.id);
    if (compatible) clean.add(entry.id);
  }
  return projected;
}
