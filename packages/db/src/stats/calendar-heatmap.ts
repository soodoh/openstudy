import type { StudyDay } from "@openstudy/domain";
import { diffStudyDays } from "@openstudy/scheduler";
import { and, lte, sql } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { reviews } from "../schema";
import { eligibleReviewsWhere } from "./eligible-reviews";
import type { ResolvedStatsScope } from "./scope";
import { computeStudyDayStreaks } from "./study-day-streaks";

interface HeatmapDay {
  readonly studyDay: StudyDay;
  readonly reviewCount: number;
  readonly durationMs: number;
  readonly level: 1 | 2 | 3 | 4;
}

export interface CalendarHeatmap {
  readonly year: number;
  readonly firstDay: StudyDay;
  readonly lastDay: StudyDay;
  readonly activeDays: readonly HeatmapDay[];
  readonly currentStreak: number;
  readonly longestStreak: number;
  readonly dailyAverage: number;
}

export function queryCalendarHeatmap(
  connection: OpenStudyDatabase,
  scope: ResolvedStatsScope,
  selectedYear?: number,
): CalendarHeatmap {
  const today = scope.currentStudyDay;
  const currentYear = Number(today.slice(0, 4));
  const year =
    selectedYear && Number.isInteger(selectedYear) && selectedYear >= 100
      ? Math.min(selectedYear, currentYear)
      : currentYear;
  const yearLabel = String(year).padStart(4, "0");
  const firstDay = `${yearLabel}-01-01`;
  const lastDay = year === currentYear ? today : `${yearLabel}-12-31`;
  const history = connection.db
    .select({
      studyDay: reviews.studyDay,
      reviewCount: sql<number>`count(*)`,
      durationMs: sql<number>`sum(${reviews.durationMs})`,
    })
    .from(reviews)
    .where(and(eligibleReviewsWhere(connection, scope), lte(reviews.studyDay, today)))
    .groupBy(reviews.studyDay)
    .orderBy(reviews.studyDay)
    .all();
  const { currentStreak, longestStreak } = computeStudyDayStreaks(
    history.map((day) => day.studyDay),
    today,
  );
  const activeDays = history.filter(({ studyDay }) => studyDay >= firstDay && studyDay <= lastDay);
  const sortedCounts = activeDays.map(({ reviewCount }) => reviewCount).sort((a, b) => a - b);
  // Nearest-rank quartiles over nonzero days only; equal counts always share a level.
  const quartile = (fraction: number) =>
    sortedCounts[Math.ceil(sortedCounts.length * fraction) - 1] ?? 0;
  const q1 = quartile(0.25);
  const q2 = quartile(0.5);
  const q3 = quartile(0.75);
  const total = activeDays.reduce((sum, day) => sum + day.reviewCount, 0);
  return {
    year,
    firstDay,
    lastDay,
    activeDays: activeDays.map((day) => ({
      ...day,
      level: day.reviewCount <= q1 ? 1 : day.reviewCount <= q2 ? 2 : day.reviewCount <= q3 ? 3 : 4,
    })),
    currentStreak,
    longestStreak,
    dailyAverage: total / (diffStudyDays(firstDay, lastDay) + 1),
  };
}
