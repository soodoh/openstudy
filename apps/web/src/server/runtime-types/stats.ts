import type {
  AnswerButtons,
  CalendarHeatmap,
  CardCounts,
  FsrsDistributions,
  FutureDue,
  ReviewHistoryBucket,
  StatsScope,
  StatsScopeResolution,
  TodaySummary,
  TrueRetention,
} from "@openstudy/db";
import type { HistoricalStatsWindow, StudyDay } from "@openstudy/domain";

export type {
  AnswerButtons,
  CalendarHeatmap,
  CardCounts,
  FsrsDistributions,
  FsrsHistogramBin,
  FutureDue,
  FutureDueBucket,
  ReviewHistoryBucket,
  ReviewHistorySeries,
  StatsScope,
  TodaySummary,
  TrueRetention,
} from "@openstudy/db";

export interface CollectionStatsRequest {
  readonly scope: StatsScope;
  readonly heatmapYear?: number;
  readonly historicalWindow: HistoricalStatsWindow;
  readonly includeSuspended?: boolean;
}

export type CollectionStatsData =
  | {
      readonly status: "ready";
      readonly currentStudyDay: StudyDay;
      readonly today: TodaySummary;
      readonly heatmap: CalendarHeatmap;
      readonly reviewHistory: readonly ReviewHistoryBucket[];
      readonly answerButtons: AnswerButtons;
      readonly cardCounts: CardCounts;
      readonly futureDue: FutureDue;
      readonly trueRetention: TrueRetention;
      readonly fsrsDistributions: FsrsDistributions;
    }
  | Extract<StatsScopeResolution, { status: "invalid_search" | "deck_not_found" }>;
