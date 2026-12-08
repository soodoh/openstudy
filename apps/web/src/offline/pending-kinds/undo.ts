import {
  type CollectionCursor,
  isSupportedPendingChange,
  OFFLINE_REVIEW_UNDO_VERSION,
  type PendingReviewUndo,
} from "@openstudy/domain";
import { LEECH_TAG } from "@openstudy/scheduler";
import { reviewRejection } from "./review-rejection";
import { always, footprint, pendingCheckpoint, text, unchanged, unverifiedReview } from "./shared";
import type { PendingEdit, PendingKind } from "./types";

/** A new Undo of a rating saved against `cursor`; null when it cannot be saved. */
export function buildReviewUndo(
  cursor: CollectionCursor,
  payload: PendingReviewUndo["command"]["payload"],
  operationId?: string,
): PendingReviewUndo | null {
  const checkpoint = pendingCheckpoint(cursor, operationId);
  if (!checkpoint) return null;
  const edit: PendingReviewUndo = {
    version: OFFLINE_REVIEW_UNDO_VERSION,
    ...checkpoint,
    command: { type: "review.offline_undo", payload },
  };
  return isSupportedPendingChange(edit) ? edit : null;
}

/** V5: Undo of the last offline Review in a Deck. */
export const undo: PendingKind<PendingEdit<typeof OFFLINE_REVIEW_UNDO_VERSION>> = {
  label: () => "Undo Review",
  projectsOnlyWhenClean: always,
  withDependencies: unchanged,
  project({ cards, notes }, entry, ctx) {
    const { ratingOperationId, reviewId } = entry.edit.command.payload;
    const rating = ctx
      .prerequisites(entry)
      .find(({ operationId }) => operationId === ratingOperationId);
    const confirmed = rating?.reviewUndo;
    if (ctx.reviews.undoShownRating(ratingOperationId, cards, notes)) return "applied";
    return confirmed?.reviewId === reviewId &&
      confirmed.syncEpoch === entry.edit.syncEpoch &&
      ctx.reviews.undoVerifiedRating(ratingOperationId, confirmed, rating?.appliedAt, cards, notes)
      ? "applied"
      : "skipped";
  },
  footprint({ localUndo }) {
    if (!localUndo) return footprint();
    const { noteId, cardIds, addedLeechTag } = localUndo;
    return footprint({
      notes: [
        {
          noteId,
          reviewed: true,
          ...(addedLeechTag ? { tags: { add: [], remove: [LEECH_TAG] } } : {}),
        },
      ],
      cards: cardIds.map((cardId) => ({ cardId, effect: "undone" })),
    });
  },
  unverifiedMessage: unverifiedReview,
  dismissLabel: "Dismiss Undo",
  route: "change",
  describe: ({ edit }) => ({ attempt: text(`Undo Review ${edit.command.payload.reviewId}.`) }),
  describeInstance: () =>
    text("The Instance kept its current Scheduling State. Dismiss Undo to keep that state."),
  rejection: (_edit, rejection) => reviewRejection(rejection),
};
