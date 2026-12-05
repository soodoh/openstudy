import type {
  CardCounts,
  FutureDue,
  StatsScopeResolution,
  TodaySummary,
  TrueRetention,
} from "@openstudy/db";
import type { StudyDay } from "@openstudy/domain";

export type {
  CardCounts,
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
    }
  | Extract<StatsScopeResolution, { status: "invalid_search" | "deck_not_found" }>;
