import type {
  ReviewHistoryBucket,
  StatsScope,
  StatsScopeResolution,
  TodaySummary,
} from "@openstudy/db";
import type { HistoricalStatsWindow, StudyDay } from "@openstudy/domain";

export type {
  ReviewHistoryBucket,
  ReviewHistorySeries,
  StatsScope,
  TodaySummary,
} from "@openstudy/db";

export interface CollectionStatsRequest {
  readonly scope: StatsScope;
  readonly historicalWindow: HistoricalStatsWindow;
}

export type CollectionStatsData =
  | {
      readonly status: "ready";
      readonly currentStudyDay: StudyDay;
      readonly today: TodaySummary;
      readonly reviewHistory: readonly ReviewHistoryBucket[];
    }
  | Extract<StatsScopeResolution, { status: "invalid_search" | "deck_not_found" }>;
