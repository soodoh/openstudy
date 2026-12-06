import {
  type Card,
  type CollectionSnapshot,
  canonicalizeTagKey,
  type Note,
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
    ({ edit }) => edit.version === 4 && edit.command.payload.targetDeckId === deckId,
  );
  const verified = sync.verified.find(({ receipt }) => receipt.reviewUndo?.targetDeckId === deckId);
  const effect = verified?.receipt.reviewUndo;
  const local =
    pending?.edit.version === 4 &&
    pending.localRating &&
    pending.edit.command.payload.reviewedAt >= (effect?.reviewedAt ?? -1);
  const target =
    local && pending?.edit.version === 4 && pending.localRating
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
      ({ edit }) => edit.version === 5 && edit.command.payload.reviewId === target.reviewId,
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
 * If a pull changed a queued rating's Card but lacks its receipt, publishing
 * the Card alone could hide an existing local Undo. Recover both together.
 */
export function pullNeedsReviewReceipt(
  sync: OfflineSyncLedger,
  changedCards: ReplicaRows<Card>,
  verifiedOperationId: string | undefined,
): boolean {
  const targets = new Set(
    sync.pending.flatMap(({ edit, problem }) =>
      edit.version === 5 && !problem ? [edit.command.payload.ratingOperationId] : [],
    ),
  );
  if (!targets.size) return false;
  const changed = new Set([
    ...changedCards.deletedIds,
    ...changedCards.upserts.map(({ id }) => id),
  ]);
  return sync.pending.some(
    ({ edit, problem }) =>
      edit.version === 4 &&
      !problem &&
      edit.operationId !== verifiedOperationId &&
      targets.has(edit.operationId) &&
      changed.has(edit.command.payload.cardId),
  );
}

export type ProjectedReviewEffect = Pick<OfflineReviewUndo, "cards" | "noteId" | "addedLeechTag">;

export function captureUndoCard(before: Card, after: Card): ReviewUndoCardEffect {
  return {
    id: before.id,
    before: before.scheduling,
    afterPrecondition: offlineCardPrecondition(after),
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
  for (const { id, before, afterPrecondition } of effect.cards) {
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
