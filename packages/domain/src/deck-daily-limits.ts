import type { DeckOverrides, DeckPresetConfig, StudyDay } from "./models";

export function activeDeckTodayLimits(overrides: DeckOverrides, day: StudyDay) {
  const limits = overrides.todayDailyLimits ?? overrides.dailyLimits;
  return limits?.studyDay === day ? limits : undefined;
}

export function resolveEffectiveDailyLimits(
  preset: Pick<DeckPresetConfig, "newPerDay" | "reviewsPerDay">,
  overrides: DeckOverrides,
  day: StudyDay,
) {
  const permanent = overrides.dailyLimits?.studyDay == null ? overrides.dailyLimits : undefined;
  const today = activeDeckTodayLimits(overrides, day);
  return {
    newPerDay: today?.newPerDay ?? permanent?.newPerDay ?? preset.newPerDay,
    reviewsPerDay: today?.reviewsPerDay ?? permanent?.reviewsPerDay ?? preset.reviewsPerDay,
  };
}
