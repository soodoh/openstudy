import {
  type CollectionReseed,
  OFFLINE_DECK_CHANGE_VERSION,
  OFFLINE_MEDIA_UPLOAD_VERSION,
  OFFLINE_NOTE_AUTHOR_VERSION,
  OFFLINE_NOTE_CHANGE_VERSION,
  OFFLINE_NOTE_EDIT_VERSION,
  OFFLINE_RATING_VERSION,
  OFFLINE_REVIEW_UNDO_VERSION,
  OFFLINE_STUDY_SETTINGS_VERSION,
  OFFLINE_TRASH_VERSION,
  offlineCommandEnvelope,
  type SupportedPendingChange,
} from "@openstudy/domain";
import type { OpenStudyDatabase } from "./client";
import { readCollectionSnapshot } from "./collection-snapshot";
import { readReplicaHistory } from "./collection-sync";
import { lookupCollectionCommandReceipt } from "./commands";
import { restoredInstanceHistory, sharesInstanceHistory } from "./replica-epoch";

interface ReplayHistory {
  /** The checkpoint names the current revision of the current history. */
  readonly isCurrent: (baseRevision: number) => boolean;
  /** Every change from the checkpoint to the current revision is recorded. */
  readonly isComplete: (baseRevision: number) => boolean;
}

// A restore rewinds revisions, so an earlier checkpoint is neither current nor continuous. Only
// changes the Instance checks against current values in the write transaction remain replayable.
const restoredHistory: ReplayHistory = { isCurrent: () => false, isComplete: () => false };

function canReplay(
  edit: SupportedPendingChange,
  revision: number,
  { isCurrent, isComplete: hasCompleteHistory }: ReplayHistory,
): boolean {
  switch (edit.version) {
    case OFFLINE_NOTE_EDIT_VERSION:
      return isCurrent(edit.baseRevision);
    case OFFLINE_DECK_CHANGE_VERSION:
      // The Instance checks the saved Deck values in the write transaction.
      return edit.baseRevision <= revision;
    case OFFLINE_RATING_VERSION:
    case OFFLINE_REVIEW_UNDO_VERSION:
      // The Instance verifies the Review or its inverse in the write transaction.
      // A retained Review ID prevents duplication if the rating receipt is missing.
      return edit.baseRevision <= revision;
    case OFFLINE_NOTE_AUTHOR_VERSION:
    case OFFLINE_STUDY_SETTINGS_VERSION:
    case OFFLINE_TRASH_VERSION:
      return hasCompleteHistory(edit.baseRevision);
    case OFFLINE_MEDIA_UPLOAD_VERSION:
      // A new Media Asset reads no Collection state. Its ID prevents a second copy, and
      // the upload replays its own receipt after a lost acknowledgement.
      return true;
    case OFFLINE_NOTE_CHANGE_VERSION:
      return edit.command.payload.resolution
        ? isCurrent(edit.baseRevision)
        : hasCompleteHistory(edit.baseRevision);
    default: {
      const exhaustive: never = edit;
      return exhaustive;
    }
  }
}

/** Read-only: assess immutable uploads against the same checkpoint as the fresh snapshot. */
export function readCollectionReseed(
  connection: OpenStudyDatabase,
  scope: Parameters<typeof readCollectionSnapshot>[1],
  previousEpoch: string | undefined,
  pending: readonly SupportedPendingChange[],
): CollectionReseed | null {
  return connection.sqlite.transaction(() => {
    const snapshot = readCollectionSnapshot(connection, scope);
    const epoch = snapshot?.cursor.syncEpoch;
    if (!snapshot || !epoch) return null;
    const { collectionId, revision } = snapshot.cursor;
    const verified = [];
    const replayable: string[] = [];
    const continuous = new Map<number, boolean>();
    function hasCompleteHistory(baseRevision: number): boolean {
      // A missing receipt proves nothing when part of the operation's history is missing.
      let complete = continuous.get(baseRevision);
      if (complete === undefined) {
        complete = readReplicaHistory(connection, collectionId, baseRevision, revision) !== null;
        continuous.set(baseRevision, complete);
      }
      return complete;
    }
    const currentHistory: ReplayHistory = {
      isCurrent: (baseRevision) => baseRevision === revision,
      isComplete: hasCompleteHistory,
    };
    for (const edit of pending) {
      if (edit.collectionId !== collectionId) continue;
      // Operation IDs are never reused, so a receipt with the same payload proves the change is
      // in this data, even when a restore started a new history after it.
      const existing = lookupCollectionCommandReceipt(
        connection,
        offlineCommandEnvelope(edit),
        revision,
      );
      if (existing) {
        if (existing.ok) verified.push(existing.receipt);
        continue;
      }
      const history =
        edit.syncEpoch === epoch
          ? currentHistory
          : restoredInstanceHistory(edit.syncEpoch, epoch)
            ? restoredHistory
            : undefined;
      if (history && canReplay(edit, revision, history)) replayable.push(edit.operationId);
    }
    return {
      snapshot,
      sameInstanceHistory:
        previousEpoch !== undefined && sharesInstanceHistory(previousEpoch, epoch),
      verified,
      replayable,
    };
  })();
}
