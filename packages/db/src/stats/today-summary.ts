import { and, eq, sql } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { reviews } from "../schema";
import { eligibleReviewsWhere, scheduledReviewKind } from "./eligible-reviews";
import type { ResolvedStatsScope } from "./scope";

export interface TodaySummary {
  readonly totalCount: number;
  readonly countsByKind: Readonly<Record<"learn" | "review" | "relearn" | "cram", number>>;
  readonly durationMs: number;
  readonly averageDurationMs: number | null;
  readonly againCount: number;
  readonly scheduledCount: number;
  readonly scheduledPassCount: number;
  readonly newCardsCount: number;
}

export function queryTodaySummary(
  connection: OpenStudyDatabase,
  scope: ResolvedStatsScope,
): TodaySummary {
  const row = connection.db
    .select({
      totalCount: sql<number>`count(*)`,
      learn: sql<number>`count(*) filter (where ${reviews.kind} = 'learn')`,
      review: sql<number>`count(*) filter (where ${reviews.kind} = 'review')`,
      relearn: sql<number>`count(*) filter (where ${reviews.kind} = 'relearn')`,
      cram: sql<number>`count(*) filter (where ${reviews.kind} = 'cram')`,
      durationMs: sql<number>`coalesce(sum(${reviews.durationMs}), 0)`,
      averageDurationMs: sql<number | null>`avg(${reviews.durationMs})`,
      againCount: sql<number>`count(*) filter (where ${scheduledReviewKind} and ${reviews.rating} = 1)`,
      scheduledCount: sql<number>`count(*) filter (where ${scheduledReviewKind})`,
      scheduledPassCount: sql<number>`count(*) filter (where ${scheduledReviewKind} and ${reviews.rating} in (2, 3, 4))`,
      // A purged Card keeps its identity; an anonymous detached import cannot be deduplicated by Card.
      newCardsCount: sql<number>`count(distinct coalesce(${reviews.cardId}, ${reviews.detachedCardId}))
      filter (where ${scheduledReviewKind} and ${reviews.cardStateBefore} = 'new')`,
    })
    .from(reviews)
    .where(
      and(eligibleReviewsWhere(connection, scope), eq(reviews.studyDay, scope.currentStudyDay)),
    )
    .get();
  if (!row) throw new Error("Today Summary aggregate returned no row.");
  const { learn, review, relearn, cram, ...totals } = row;
  return { ...totals, countsByKind: { learn, review, relearn, cram } };
}
