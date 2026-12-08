import type { OFFLINE_REVIEW_UNDO_VERSION } from "@openstudy/domain";
import { reviewRejection } from "./review-rejection";
import { always, text, unchanged, unverifiedReview } from "./shared";
import type { PendingEdit, PendingKind } from "./types";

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
  unverifiedMessage: unverifiedReview,
  dismissLabel: "Dismiss Undo",
  route: "change",
  describe: ({ edit }) => ({ attempt: text(`Undo Review ${edit.command.payload.reviewId}.`) }),
  describeInstance: () =>
    text("The Instance kept its current Scheduling State. Dismiss Undo to keep that state."),
  rejection: (_edit, rejection) => reviewRejection(rejection),
};
