import {
  type CollectionCursor,
  canonicalizeTagKey,
  isSupportedPendingChange,
  mergeOfflineNoteTags,
  OFFLINE_RATING_VERSION,
  type PendingRating,
  RATING_LABELS,
  type TodayReviewActivity,
} from "@openstudy/domain";
import {
  buryCard,
  LEECH_TAG,
  matchOfflineCardState,
  type ScheduleReviewResult,
} from "@openstudy/scheduler";
import { captureUndoCard } from "../review-undo";
import { reviewRejection } from "./review-rejection";
import {
  always,
  footprint,
  pendingCheckpoint,
  sendDependencies,
  text,
  unverifiedReview,
} from "./shared";
import type { PendingEdit, PendingKind } from "./types";

/** A new rating saved against `cursor`; null when it cannot be saved. */
export function buildRating(
  cursor: CollectionCursor,
  payload: PendingRating["command"]["payload"],
  operationId?: string,
): PendingRating | null {
  const checkpoint = pendingCheckpoint(cursor, operationId);
  if (!checkpoint) return null;
  const edit: PendingRating = {
    version: OFFLINE_RATING_VERSION,
    ...checkpoint,
    command: { type: "review.offline_rate", payload },
  };
  return isSupportedPendingChange(edit) ? edit : null;
}

/** The Today Summary inputs of a rating, so a later Undo can subtract it. */
export function todayReview(rating: ScheduleReviewResult, cardId: string): TodayReviewActivity {
  const { studyDay, kind, rating: value, durationMs, cardStateBefore } = rating;
  return { cardId, studyDay, kind, rating: value, durationMs, cardStateBefore };
}

/** V4: a Card rated in offline study. */
export const rating: PendingKind<PendingEdit<typeof OFFLINE_RATING_VERSION>> = {
  label: (edit) => `Rate Card: ${RATING_LABELS[edit.command.payload.rating]}`,
  projectsOnlyWhenClean: always,
  withDependencies: sendDependencies,
  project({ cards, notes }, entry, ctx) {
    const { edit, localRating } = entry;
    const { cardId, before, dayLoad } = edit.command.payload;
    const card = cards.get(cardId);
    const note = card && notes.get(card.noteId);
    // A canonical pull may arrive before a receipt. Never overlay stale state or count twice.
    if (
      !localRating ||
      !card ||
      card.trashedAt !== null ||
      !note ||
      note.trashedAt !== null ||
      !matchOfflineCardState(card, before, ctx.prerequisites(entry), dayLoad === undefined)
    )
      return "skipped";
    const rated = { ...card, scheduling: localRating.nextScheduling };
    const inverse = ctx.reviews.capturesInverse(edit.operationId)
      ? [captureUndoCard(card, rated)]
      : undefined;
    cards.set(cardId, rated);
    const untilDay = localRating.buriedUntilDay;
    if (untilDay)
      for (const id of localRating.buriedSiblingIds) {
        const sibling = cards.get(id);
        if (
          sibling?.noteId === card.noteId &&
          sibling.trashedAt === null &&
          !sibling.scheduling.suspended &&
          (sibling.scheduling.buriedUntilDay ?? "") < untilDay
        ) {
          const buried = {
            ...sibling,
            scheduling: buryCard(sibling.scheduling, untilDay, "sibling"),
          };
          cards.set(id, buried);
          if (inverse) inverse.push(captureUndoCard(sibling, buried));
        }
      }
    const addedLeechTag =
      localRating.addedLeechTag && !note.tags.some((tag) => canonicalizeTagKey(tag) === LEECH_TAG);
    if (addedLeechTag) {
      notes.set(note.id, {
        ...note,
        tags: mergeOfflineNoteTags(note.tags, { add: [LEECH_TAG], remove: [] }),
      });
    }
    ctx.reviews.showRating(
      edit.operationId,
      { ...localRating, cardId, undoneAt: null },
      inverse && { cards: inverse, noteId: note.id, addedLeechTag },
    );
    return "applied";
  },
  footprint({ edit, localRating }) {
    const { cardId } = edit.command.payload;
    const cards = [{ cardId, effect: "scheduled" } as const];
    // A rating saved before its local result was recorded wrote only its Card, as far as this
    // device knows.
    if (!localRating) return footprint({ cards });
    const { noteId, addedLeechTag } = localRating;
    return footprint({
      cards,
      notes: [
        {
          noteId,
          reviewed: true,
          ...(addedLeechTag ? { tags: { add: [LEECH_TAG], remove: [] } } : {}),
        },
      ],
      rating: { cardId, local: localRating },
    });
  },
  unverifiedMessage: unverifiedReview,
  dismissLabel: "Dismiss rating",
  verifiedRecord: ({ edit, localRating }) =>
    localRating ? { review: todayReview(localRating, edit.command.payload.cardId) } : {},
  route: "change",
  describe({ edit }) {
    const { reviewedAt, studyDay } = edit.command.payload;
    return {
      attempt: text(`Answered ${new Date(reviewedAt).toLocaleString()} · Study Day ${studyDay}`),
    };
  },
  describeInstance: () =>
    text("This rating was not verified. Dismiss it before starting a fresh Review."),
  rejection: (_edit, rejection) => reviewRejection(rejection),
};
