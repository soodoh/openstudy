export const HISTORICAL_STATS_WINDOW_DAYS = {
  "1m": 30,
  "3m": 90,
  "1y": 365,
  all: null,
} as const;

export type HistoricalStatsWindow = keyof typeof HISTORICAL_STATS_WINDOW_DAYS;

export function isHistoricalStatsWindow(value: unknown): value is HistoricalStatsWindow {
  return typeof value === "string" && Object.hasOwn(HISTORICAL_STATS_WINDOW_DAYS, value);
}
