import type { ReviewKind } from "@openstudy/domain";
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { cards, reviews } from "../schema";
import type { ResolvedStatsScope } from "./scope";

const activityByKind = {
  learn: "scheduled",
  review: "scheduled",
  relearn: "scheduled",
  cram: "cram",
  manual: "excluded",
  rescheduled: "excluded",
} as const satisfies Record<ReviewKind, "scheduled" | "cram" | "excluded">;

const reviewKinds = Object.keys(activityByKind) as ReviewKind[];
const eligibleKinds = reviewKinds.filter((kind) => activityByKind[kind] !== "excluded");

export const scheduledReviewKind = inArray(
  reviews.kind,
  reviewKinds.filter((kind) => activityByKind[kind] === "scheduled"),
);

export function eligibleReviewsWhere(connection: OpenStudyDatabase, scope: ResolvedStatsScope) {
  // Only Collection history can see retained Reviews without a live Card in scope.
  const scopedCards =
    scope.scope.kind === "collection"
      ? undefined
      : connection.db.select({ id: cards.id }).from(cards).where(scope.activeCardsWhere);
  return and(
    eq(reviews.collectionId, scope.collectionId),
    isNull(reviews.undoneAt),
    inArray(reviews.kind, eligibleKinds),
    scopedCards && isNotNull(reviews.cardId),
    scopedCards && inArray(reviews.cardId, scopedCards),
  );
}
