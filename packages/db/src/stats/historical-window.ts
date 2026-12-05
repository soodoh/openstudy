import {
  HISTORICAL_STATS_WINDOW_DAYS,
  type HistoricalStatsWindow,
  type StudyDay,
} from "@openstudy/domain";
import { addStudyDays } from "@openstudy/scheduler";
import { and, gte, lte } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { reviews } from "../schema";
import { eligibleReviewsWhere } from "./eligible-reviews";
import type { ResolvedStatsScope } from "./scope";

export interface ResolvedHistoricalStatsWindow {
  readonly preset: HistoricalStatsWindow;
  readonly startDay: StudyDay | null;
  readonly endDay: StudyDay;
}

export function resolveHistoricalStatsWindow(
  connection: OpenStudyDatabase,
  scope: ResolvedStatsScope,
  preset: HistoricalStatsWindow,
): ResolvedHistoricalStatsWindow {
  const endDay = scope.currentStudyDay;
  const days = HISTORICAL_STATS_WINDOW_DAYS[preset];
  if (days !== null) return { preset, startDay: addStudyDays(endDay, 1 - days), endDay };

  const earliest = connection.db
    .select({ studyDay: reviews.studyDay })
    .from(reviews)
    .where(and(eligibleReviewsWhere(connection, scope), lte(reviews.studyDay, endDay)))
    .orderBy(reviews.studyDay)
    .limit(1)
    .get();
  return { preset, startDay: earliest?.studyDay ?? null, endDay };
}

export function historicalReviewDayBounds(window: ResolvedHistoricalStatsWindow) {
  return and(
    window.startDay === null ? undefined : gte(reviews.studyDay, window.startDay),
    lte(reviews.studyDay, window.endDay),
  );
}
