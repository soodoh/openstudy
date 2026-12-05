import type { DeckOverrides, StudyDay } from "@openstudy/domain";
import { ankiFloat } from "./deck-preset-import";
import type { AnkiSourceStudyDay } from "./source-study-day";
import type { AnkiCollectionInfo, AnkiDayLimit, AnkiNormalDeck } from "./types";

export function mapAnkiDeckOverrides(
  deck: AnkiNormalDeck,
  collection: AnkiCollectionInfo,
  sourceDay: AnkiSourceStudyDay | null,
  receivingDay: StudyDay,
) {
  const issues: string[] = [];
  function dailyLimit(value: number | null): number | undefined {
    if (value === null) return undefined;
    if (Number.isSafeInteger(value) && value >= 0) return value;
    issues.push("Invalid per-Deck daily limit was not imported");
    return undefined;
  }
  function todayLimit(value: AnkiDayLimit | null): number | undefined {
    if (value === null) return undefined;
    if (!sourceDay) issues.push("Unverifiable today-only daily limit was not imported");
    else if (value.today < sourceDay.index)
      issues.push("Expired today-only daily limit was not imported");
    else if (value.today > sourceDay.index)
      issues.push("Unverifiable today-only daily limit was not imported");
    else return dailyLimit(value.limit);
    return undefined;
  }
  function limits(newPerDay: number | undefined, reviewsPerDay: number | undefined) {
    return newPerDay === undefined && reviewsPerDay === undefined
      ? undefined
      : {
          ...(newPerDay !== undefined && { newPerDay }),
          ...(reviewsPerDay !== undefined && { reviewsPerDay }),
        };
  }
  const dailyLimits = limits(dailyLimit(deck.newLimit), dailyLimit(deck.reviewLimit));
  const today = limits(todayLimit(deck.newLimitToday), todayLimit(deck.reviewLimitToday));
  const desiredRetention =
    deck.desiredRetention === null ? null : ankiFloat(deck.desiredRetention, collection);
  const validRetention =
    desiredRetention !== null && desiredRetention >= 0.7 && desiredRetention <= 0.99;
  if (desiredRetention !== null && !validRetention)
    issues.push("Invalid per-Deck desired retention was not imported");
  const overrides: DeckOverrides = {
    ...(dailyLimits && { dailyLimits }),
    ...(today && { todayDailyLimits: { ...today, studyDay: receivingDay } }),
    ...(validRetention && { desiredRetention }),
  };
  return { overrides, issues: [...new Set(issues)] };
}
