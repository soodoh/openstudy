import type { FsrsDistributions, StatsScopeResolution, TodaySummary } from "@openstudy/db";
import type { StudyDay } from "@openstudy/domain";

export type { FsrsDistributions, FsrsHistogramBin, StatsScope, TodaySummary } from "@openstudy/db";

export type CollectionStatsData =
  | {
      readonly status: "ready";
      readonly currentStudyDay: StudyDay;
      readonly today: TodaySummary;
      readonly fsrsDistributions: FsrsDistributions;
    }
  | Extract<StatsScopeResolution, { status: "invalid_search" | "deck_not_found" }>;
