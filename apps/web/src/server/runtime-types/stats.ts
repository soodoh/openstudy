import type { CardCounts, StatsScopeResolution, TodaySummary } from "@openstudy/db";
import type { StudyDay } from "@openstudy/domain";

export type { CardCounts, StatsScope, TodaySummary } from "@openstudy/db";

export type CollectionStatsData =
  | {
      readonly status: "ready";
      readonly currentStudyDay: StudyDay;
      readonly today: TodaySummary;
      readonly cardCounts: CardCounts;
    }
  | Extract<StatsScopeResolution, { status: "invalid_search" | "deck_not_found" }>;
