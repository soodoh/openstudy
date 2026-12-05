import type {
  CardCounts,
  FsrsDistributions,
  FutureDue,
  StatsScopeResolution,
  TodaySummary,
  TrueRetention,
} from "@openstudy/db";
import type { StudyDay } from "@openstudy/domain";

export type {
  CardCounts,
  FsrsDistributions,
  FsrsHistogramBin,
  FutureDue,
  FutureDueBucket,
  StatsScope,
  TodaySummary,
  TrueRetention,
} from "@openstudy/db";

export type CollectionStatsData =
  | {
      readonly status: "ready";
      readonly currentStudyDay: StudyDay;
      readonly today: TodaySummary;
      readonly cardCounts: CardCounts;
      readonly futureDue: FutureDue;
      readonly trueRetention: TrueRetention;
      readonly fsrsDistributions: FsrsDistributions;
    }
  | Extract<StatsScopeResolution, { status: "invalid_search" | "deck_not_found" }>;
