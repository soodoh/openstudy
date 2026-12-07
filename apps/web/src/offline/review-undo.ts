import {
  type Card,
  type CollectionSnapshot,
  canonicalizeTagKey,
  type Note,
  OFFLINE_RATING_VERSION,
  OFFLINE_REVIEW_UNDO_VERSION,
  type OfflineReviewUndo,
  type ReplicaRows,
  type ReviewUndoCardEffect,
} from "@openstudy/domain";
import { LEECH_TAG, offlineCardPrecondition } from "@openstudy/scheduler";
import type { OfflinePendingChange, OfflineSyncLedger } from "./sync-ledger";

export interface LocalUndoImpact {
  readonly noteId: string;
  readonly cardIds: readonly string[];
  readonly addedLeechTag: boolean;
}

export function affectsLeechTag(entry: OfflinePendingChange, noteId: string | undefined): boolean {
  const effect = entry.localUndo ?? entry.localRating;
  return effect !== undefined && effect.noteId === noteId && effect.addedLeechTag;
}

/** Only the last Review in this Deck made by offline study on this device is undoable. */
export function latestOfflineReview(
  snapshot: CollectionSnapshot,
  sync: OfflineSyncLedger,
  deckId: string,
) {
  const pending = sync.pending.findLast(
    ({ edit }) =>
      edit.version === OFFLINE_RATING_VERSION && edit.command.payload.targetDeckId === deckId,
  );
  const verified = sync.verified.find(({ receipt }) => receipt.reviewUndo?.targetDeckId === deckId);
  const effect = verified?.receipt.reviewUndo;
  const local =
    pending?.edit.version === OFFLINE_RATING_VERSION &&
    pending.localRating &&
    pending.edit.command.payload.reviewedAt >= (effect?.reviewedAt ?? -1);
  const target =
    local && pending?.edit.version === OFFLINE_RATING_VERSION && pending.localRating
      ? {
          id: pending.id,
          operationId: pending.edit.operationId,
          reviewId: pending.edit.command.payload.id,
          syncEpoch: pending.edit.syncEpoch,
          impact: {
            noteId: pending.localRating.noteId,
            cardIds: [pending.edit.command.payload.cardId, ...pending.localRating.buriedSiblingIds],
            addedLeechTag: pending.localRating.addedLeechTag,
          },
        }
      : verified && effect && !verified.previousHistory && verified.releasesDependents
        ? {
            id: verified.id,
            operationId: verified.receipt.operationId,
            reviewId: effect.reviewId,
            syncEpoch: effect.syncEpoch,
            impact: {
              noteId: effect.noteId,
              cardIds: effect.cards.map(({ id }) => id),
              addedLeechTag: effect.addedLeechTag,
            },
          }
        : undefined;
  if (
    !target ||
    (local && pending?.problem) ||
    target.syncEpoch !== snapshot.cursor.syncEpoch ||
    sync.pending.some(
      ({ edit }) =>
        edit.version === OFFLINE_REVIEW_UNDO_VERSION &&
        edit.command.payload.reviewId === target.reviewId,
    ) ||
    sync.verified.some(
      ({ receipt }) =>
        receipt.commandType === "review.offline_undo" &&
        receipt.entityIds.includes(target.reviewId),
    )
  )
    return undefined;
  return target;
}

/**
 * If a changed Card appears to contain a pending rating, don't publish it
 * without its receipt. A different due date is possible after a load adjustment;
 * time and count only trigger recovery, never verify the rating themselves.
 */
export function pullNeedsReviewReceipt(
  sync: OfflineSyncLedger,
  changedCards: ReplicaRows<Card>,
  verifiedOperationId: string | undefined,
): boolean {
  if (!sync.pending.length || !changedCards.upserts.length) return false;
  const changed = new Map(changedCards.upserts.map(({ id, scheduling }) => [id, scheduling]));
  return sync.pending.some(({ edit, problem, localRating }) => {
    if (
      edit.version !== OFFLINE_RATING_VERSION ||
      !localRating ||
      problem ||
      edit.operationId === verifiedOperationId
    ) {
      return false;
    }
    const { cardId, reviewedAt } = edit.command.payload;
    const scheduling = changed.get(cardId);
    return (
      scheduling?.lastReviewAt === reviewedAt && scheduling.reps === localRating.nextScheduling.reps
    );
  });
}

export function canQueueReviewUndo(sync: OfflineSyncLedger): boolean {
  // Receipt recovery hasn't yet published any changes to the saved replica.
  return !sync.needsReseed || sync.awaitingReviewReceipt === true;
}

export type ProjectedReviewEffect = Pick<OfflineReviewUndo, "cards" | "noteId" | "addedLeechTag">;

export function captureUndoCard(before: Card, after: Card): ReviewUndoCardEffect {
  return {
    id: before.id,
    before: before.scheduling,
    after: offlineCardPrecondition(after),
  };
}

/** Validate every coupled effect before changing any of the local view. */
export function restoreReviewEffect(
  cards: Map<string, Card>,
  notes: Map<string, Note>,
  effect: ProjectedReviewEffect,
  appliedAt?: number,
): boolean {
  const note = notes.get(effect.noteId);
  if (
    !note ||
    note.trashedAt !== null ||
    (effect.addedLeechTag && !note.tags.some((tag) => canonicalizeTagKey(tag) === LEECH_TAG))
  )
    return false;
  const restored: Card[] = [];
  for (const { id, before, after: afterPrecondition } of effect.cards) {
    const card = cards.get(id);
    if (
      !card ||
      card.trashedAt !== null ||
      (appliedAt !== undefined && card.updatedAt !== appliedAt) ||
      offlineCardPrecondition(card) !== afterPrecondition
    )
      return false;
    restored.push({ ...card, scheduling: before });
  }
  for (const card of restored) cards.set(card.id, card);
  if (effect.addedLeechTag) {
    notes.set(note.id, {
      ...note,
      tags: note.tags.filter((tag) => canonicalizeTagKey(tag) !== LEECH_TAG),
    });
  }
  return true;
}
