import { HISTORICAL_STATS_WINDOW_DAYS, type StudyDay } from "@openstudy/domain";
import {
  addStudyDays,
  compareStudyDays,
  diffStudyDays,
  getStudyDayWeekday,
} from "@openstudy/scheduler";
import { and, sql } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { reviews } from "../schema";
import { eligibleReviewsWhere } from "./eligible-reviews";
import { historicalReviewDayBounds, type ResolvedHistoricalStatsWindow } from "./historical-window";
import { historicalReviewMaturity } from "./review-maturity";
import type { ResolvedStatsScope } from "./scope";

export type ReviewHistorySeries = "learn" | "young" | "mature" | "unknown" | "relearn" | "cram";

export interface ReviewHistoryBucket {
  readonly startDay: StudyDay;
  readonly endDay: StudyDay;
  readonly counts: Readonly<Record<ReviewHistorySeries, number>>;
  readonly durationMs: Readonly<Record<ReviewHistorySeries, number>>;
}

const reviewSeries = sql<ReviewHistorySeries>`
  case when ${reviews.kind} = 'review' then coalesce(${historicalReviewMaturity}, 'unknown')
  else ${reviews.kind} end
`;

const daysSinceMonday = { mon: 0, tue: 1, wed: 2, thu: 3, fri: 4, sat: 5, sun: 6 };
const startOfMonth = (day: StudyDay): StudyDay => `${day.slice(0, 7)}-01`;
const bucketRules = {
  day: {
    groupBy: reviews.studyDay,
    start: (day: StudyDay) => day,
    next: (day: StudyDay) => addStudyDays(day, 1),
  },
  week: {
    groupBy: sql<StudyDay>`date(${reviews.studyDay}, '-6 days', 'weekday 1')`,
    start: (day: StudyDay) => addStudyDays(day, -daysSinceMonday[getStudyDayWeekday(day)]),
    next: (day: StudyDay) => addStudyDays(day, 7),
  },
  month: {
    groupBy: sql<StudyDay>`date(${reviews.studyDay}, 'start of month')`,
    start: startOfMonth,
    next: (day: StudyDay) => startOfMonth(addStudyDays(day, 32)),
  },
};

function bucketSize(window: ResolvedHistoricalStatsWindow, startDay: StudyDay) {
  switch (window.preset) {
    case "1m":
    case "3m":
      return "day";
    case "1y":
      return "week";
    case "all":
      return diffStudyDays(startDay, window.endDay) + 1 < HISTORICAL_STATS_WINDOW_DAYS["1y"]
        ? "week"
        : "month";
  }
}

export function queryReviewHistory(
  connection: OpenStudyDatabase,
  scope: ResolvedStatsScope,
  window: ResolvedHistoricalStatsWindow,
): readonly ReviewHistoryBucket[] {
  const { startDay, endDay } = window;
  if (startDay === null) return [];
  const rule = bucketRules[bucketSize(window, startDay)];
  const rows = connection.db
    .select({
      bucketStart: rule.groupBy,
      series: reviewSeries,
      count: sql<number>`count(*)`,
      durationMs: sql<number>`sum(${reviews.durationMs})`,
    })
    .from(reviews)
    .where(and(eligibleReviewsWhere(connection, scope), historicalReviewDayBounds(window)))
    .groupBy(rule.groupBy, reviewSeries)
    .all();

  const buckets = new Map<StudyDay, ReviewHistoryBucket>();
  for (let day = rule.start(startDay); day <= endDay; day = rule.next(day)) {
    const bucketEnd = addStudyDays(rule.next(day), -1);
    buckets.set(day, {
      startDay: compareStudyDays(day, startDay) < 0 ? startDay : day,
      endDay: compareStudyDays(bucketEnd, endDay) > 0 ? endDay : bucketEnd,
      counts: { learn: 0, young: 0, mature: 0, unknown: 0, relearn: 0, cram: 0 },
      durationMs: { learn: 0, young: 0, mature: 0, unknown: 0, relearn: 0, cram: 0 },
    });
  }
  for (const row of rows) {
    const bucket = buckets.get(row.bucketStart);
    if (!bucket)
      throw new Error(`Review history returned an unexpected bucket: ${row.bucketStart}`);
    buckets.set(row.bucketStart, {
      ...bucket,
      counts: { ...bucket.counts, [row.series]: row.count },
      durationMs: { ...bucket.durationMs, [row.series]: row.durationMs },
    });
  }
  return [...buckets.values()];
}
