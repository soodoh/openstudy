import type {
  CalendarHeatmap,
  StatsScope,
  StatsScopeResolution,
  TodaySummary,
} from "@openstudy/db";
import type { StudyDay } from "@openstudy/domain";

export type { CalendarHeatmap, StatsScope, TodaySummary } from "@openstudy/db";

export type CollectionStatsRequest = StatsScope & { readonly heatmapYear?: number };

export type CollectionStatsData =
  | {
      readonly status: "ready";
      readonly currentStudyDay: StudyDay;
      readonly today: TodaySummary;
      readonly heatmap: CalendarHeatmap;
    }
  | Extract<StatsScopeResolution, { status: "invalid_search" | "deck_not_found" }>;
