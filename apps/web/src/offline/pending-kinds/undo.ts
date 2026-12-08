import type { OFFLINE_REVIEW_UNDO_VERSION } from "@openstudy/domain";
import { reviewRejection } from "./review-rejection";
import { always, unchanged, unverifiedReview } from "./shared";
import type { PendingEdit, PendingKind } from "./types";

/** V5: Undo of the last offline Review in a Deck. */
export const undo: PendingKind<PendingEdit<typeof OFFLINE_REVIEW_UNDO_VERSION>> = {
  label: () => "Undo Review",
  projectsOnlyWhenClean: always,
  withDependencies: unchanged,
  unverifiedMessage: unverifiedReview,
  dismissLabel: "Dismiss Undo",
  route: "change",
  rejection: (_edit, rejection) => reviewRejection(rejection),
};
