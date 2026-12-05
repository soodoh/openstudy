import type { StatsScopeResolution, TodaySummary } from "@openstudy/db";
import type { StudyDay } from "@openstudy/domain";

export type { StatsScope, TodaySummary } from "@openstudy/db";

export type CollectionStatsData =
  | {
      readonly status: "ready";
      readonly currentStudyDay: StudyDay;
      readonly today: TodaySummary;
    }
  | Extract<StatsScopeResolution, { status: "invalid_search" | "deck_not_found" }>;
