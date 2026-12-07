import type { StudyDay } from "./models";

/** M6 Today Summary counters for eligible Reviews on one Study Day. */
export interface TodayStatsCounters {
  readonly countsByKind: Readonly<Record<"learn" | "review" | "relearn" | "cram", number>>;
  readonly durationMs: number;
  readonly againCount: number;
  readonly scheduledCount: number;
  readonly scheduledPassCount: number;
  readonly newCardsCount: number;
}

export interface TodaySummary extends TodayStatsCounters {
  readonly totalCount: number;
  readonly averageDurationMs: number | null;
}

export interface TodayStatsBaseline {
  readonly currentStudyDay: StudyDay;
  readonly collection: TodayStatsCounters;
  /** Direct Home Deck counters only. Decks without eligible Reviews today are omitted. */
  readonly byHomeDeck: Readonly<Record<string, TodayStatsCounters>>;
  readonly streakBeforeToday: number;
  readonly studiedYesterday: boolean;
}
