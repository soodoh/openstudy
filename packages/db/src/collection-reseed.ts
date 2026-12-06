import {
  type CollectionReseed,
  offlineCommandEnvelope,
  type SupportedPendingNoteChange,
} from "@openstudy/domain";
import type { OpenStudyDatabase } from "./client";
import { readCollectionSnapshot } from "./collection-snapshot";
import { readReplicaHistory } from "./collection-sync";
import { lookupCollectionCommandReceipt } from "./commands";
import { sharesInstanceHistory } from "./replica-epoch";

/** Read-only: assess immutable uploads against the same checkpoint as the fresh snapshot. */
export function readCollectionReseed(
  connection: OpenStudyDatabase,
  scope: Parameters<typeof readCollectionSnapshot>[1],
  previousEpoch: string | undefined,
  pending: readonly SupportedPendingNoteChange[],
): CollectionReseed | null {
  return connection.sqlite.transaction(() => {
    const snapshot = readCollectionSnapshot(connection, scope);
    const epoch = snapshot?.cursor.syncEpoch;
    if (!snapshot || !epoch) return null;
    const { collectionId, revision } = snapshot.cursor;
    const verified = [];
    const replayable: string[] = [];
    const continuous = new Map<number, boolean>();
    for (const edit of pending) {
      if (edit.collectionId !== collectionId || !sharesInstanceHistory(edit.syncEpoch, epoch))
        continue;
      const existing = lookupCollectionCommandReceipt(
        connection,
        offlineCommandEnvelope(edit),
        revision,
      );
      if (existing) {
        if (existing.ok) verified.push(existing.receipt);
        continue;
      }
      if (edit.syncEpoch !== epoch) continue;
      const { baseRevision } = edit;
      if (edit.version === 1 || edit.command.payload.resolution) {
        if (baseRevision === revision) replayable.push(edit.operationId);
        continue;
      }
      // A missing receipt proves nothing when part of the operation's history is missing.
      let complete = continuous.get(baseRevision);
      if (complete === undefined) {
        complete = readReplicaHistory(connection, collectionId, baseRevision, revision) !== null;
        continuous.set(baseRevision, complete);
      }
      if (complete) replayable.push(edit.operationId);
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
