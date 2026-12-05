import type {
  CardCounts,
  ReviewHistoryBucket,
  StatsScope,
  StatsScopeResolution,
  TodaySummary,
  TrueRetention,
} from "@openstudy/db";
import type { HistoricalStatsWindow, StudyDay } from "@openstudy/domain";

export type {
  CardCounts,
  ReviewHistoryBucket,
  ReviewHistorySeries,
  StatsScope,
  TodaySummary,
  TrueRetention,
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
      readonly cardCounts: CardCounts;
      readonly trueRetention: TrueRetention;
    }
  | Extract<StatsScopeResolution, { status: "invalid_search" | "deck_not_found" }>;
