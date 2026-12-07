import type { TodaySummary } from "@openstudy/domain";
import { and, eq, sql } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { reviews } from "../schema";
import { eligibleReviewsWhere, scheduledReviewKind } from "./eligible-reviews";
import type { ResolvedStatsScope } from "./scope";

export const todayStatsCountersSelect = {
  countsByKind: {
    learn: sql<number>`count(*) filter (where ${reviews.kind} = 'learn')`,
    review: sql<number>`count(*) filter (where ${reviews.kind} = 'review')`,
    relearn: sql<number>`count(*) filter (where ${reviews.kind} = 'relearn')`,
    cram: sql<number>`count(*) filter (where ${reviews.kind} = 'cram')`,
  },
  durationMs: sql<number>`coalesce(sum(${reviews.durationMs}), 0)`,
  againCount: sql<number>`count(*) filter (where ${scheduledReviewKind} and ${reviews.rating} = 1)`,
  scheduledCount: sql<number>`count(*) filter (where ${scheduledReviewKind})`,
  scheduledPassCount: sql<number>`count(*) filter (where ${scheduledReviewKind} and ${reviews.rating} in (2, 3, 4))`,
  // Purged Cards retain their OpenStudy ID. Unlinked imports only have snapshot-scoped identity.
  newCardsCount: sql<number>`count(distinct coalesce(
      'card:' || coalesce(${reviews.cardId}, ${reviews.detachedCardId}),
      'anki:' || ${reviews.detachedImportCardKey}
    )) filter (where ${scheduledReviewKind} and ${reviews.cardStateBefore} = 'new')`,
};

export function queryTodaySummary(
  connection: OpenStudyDatabase,
  scope: ResolvedStatsScope,
): TodaySummary {
  const row = connection.db
    .select({
      ...todayStatsCountersSelect,
      totalCount: sql<number>`count(*)`,
      averageDurationMs: sql<number | null>`avg(${reviews.durationMs})`,
    })
    .from(reviews)
    .where(
      and(eligibleReviewsWhere(connection, scope), eq(reviews.studyDay, scope.currentStudyDay)),
    )
    .get();
  if (!row) throw new Error("Today Summary aggregate returned no row.");
  return row;
}
