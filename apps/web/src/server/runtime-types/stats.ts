import type {
  CalendarHeatmap,
  CardCounts,
  FsrsDistributions,
  StatsScope,
  StatsScopeResolution,
  TodaySummary,
  TrueRetention,
} from "@openstudy/db";
import type { StudyDay } from "@openstudy/domain";

export type {
  CalendarHeatmap,
  CardCounts,
  FsrsDistributions,
  FsrsHistogramBin,
  StatsScope,
  TodaySummary,
  TrueRetention,
} from "@openstudy/db";

export type CollectionStatsRequest = StatsScope & {
  readonly heatmapYear?: number;
  readonly includeSuspended?: boolean;
};

export type CollectionStatsData =
  | {
      readonly status: "ready";
      readonly currentStudyDay: StudyDay;
      readonly today: TodaySummary;
      readonly heatmap: CalendarHeatmap;
      readonly cardCounts: CardCounts;
      readonly trueRetention: TrueRetention;
      readonly fsrsDistributions: FsrsDistributions;
    }
  | Extract<StatsScopeResolution, { status: "invalid_search" | "deck_not_found" }>;
