import type { ReviewRating } from "@openstudy/domain";
import { and, isNotNull, ne, or, sql } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { reviews } from "../schema";
import { eligibleReviewsWhere, scheduledReviewKind } from "./eligible-reviews";
import { historicalReviewDayBounds, type ResolvedHistoricalStatsWindow } from "./historical-window";
import { historicalReviewMaturity } from "./review-maturity";
import type { ResolvedStatsScope } from "./scope";

type AnswerButtonsGroup = "learning" | "young" | "mature";
type RatingCounts = Readonly<Record<ReviewRating, number>>;
export type AnswerButtons = Readonly<Record<AnswerButtonsGroup, RatingCounts>>;

const reviewGroup = sql<AnswerButtonsGroup>`
  case when ${reviews.kind} = 'review' then ${historicalReviewMaturity} else 'learning' end
`;

function countRating(rating: ReviewRating) {
  return sql<number>`count(*) filter (where ${reviews.rating} = ${rating})`;
}

function emptyRatingCounts(): RatingCounts {
  return { 1: 0, 2: 0, 3: 0, 4: 0 };
}

export function queryAnswerButtons(
  connection: OpenStudyDatabase,
  scope: ResolvedStatsScope,
  window: ResolvedHistoricalStatsWindow,
): AnswerButtons {
  const counts = {
    learning: emptyRatingCounts(),
    young: emptyRatingCounts(),
    mature: emptyRatingCounts(),
  };
  if (window.startDay === null) return counts;

  const groups = connection.db
    .select({
      group: reviewGroup,
      ratings: { 1: countRating(1), 2: countRating(2), 3: countRating(3), 4: countRating(4) },
    })
    .from(reviews)
    .where(
      and(
        eligibleReviewsWhere(connection, scope),
        historicalReviewDayBounds(window),
        scheduledReviewKind,
        isNotNull(reviews.rating),
        // A review-kind row needs a known pre-review interval to classify its rating.
        or(ne(reviews.kind, "review"), isNotNull(reviews.scheduledDaysBefore)),
      ),
    )
    .groupBy(reviewGroup)
    .all();

  for (const { group, ratings } of groups) counts[group] = ratings;
  return counts;
}
