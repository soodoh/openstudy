import {
  type OFFLINE_RATING_VERSION,
  RATING_LABELS,
  type TodayReviewActivity,
} from "@openstudy/domain";
import type { ScheduleReviewResult } from "@openstudy/scheduler";
import { reviewRejection } from "./review-rejection";
import { always, sendDependencies, unverifiedReview } from "./shared";
import type { PendingEdit, PendingKind } from "./types";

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
  unverifiedMessage: unverifiedReview,
  dismissLabel: "Dismiss rating",
  verifiedRecord: ({ edit, localRating }) =>
    localRating ? { review: todayReview(localRating, edit.command.payload.cardId) } : {},
  route: "change",
  rejection: (_edit, rejection) => reviewRejection(rejection),
};
