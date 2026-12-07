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

/** Applies a Deck override patch; `null` clears a field and `undefined` keeps it. */
export function mergeDeckOverrides(existing: DeckOverrides, patch: DeckOverrides): DeckOverrides {
  const legacyDated = patch.dailyLimits;
  if (
    legacyDated?.studyDay != null &&
    patch.todayDailyLimits === undefined &&
    (existing.todayDailyLimits != null ||
      (existing.dailyLimits != null && existing.dailyLimits.studyDay == null))
  ) {
    // Legacy date-bearing writes must not replace permanent limits or lose to an existing dated layer.
    const { dailyLimits: _dailyLimits, ...other } = patch;
    patch = { ...other, todayDailyLimits: { ...legacyDated, studyDay: legacyDated.studyDay } };
  }
  const merged: {
    dailyLimits?: DeckOverrides["dailyLimits"];
    todayDailyLimits?: DeckOverrides["todayDailyLimits"];
    desiredRetention?: DeckOverrides["desiredRetention"];
    examDeadline?: DeckOverrides["examDeadline"];
  } = {};

  const applyField = <K extends keyof DeckOverrides>(key: K) => {
    if (patch[key] !== undefined) {
      if (patch[key] !== null) {
        merged[key] = patch[key];
      }
    } else if (existing[key] !== undefined && existing[key] !== null) {
      merged[key] = existing[key];
    }
  };

  applyField("dailyLimits");
  applyField("todayDailyLimits");
  const dated = existing.dailyLimits;
  if (
    patch.dailyLimits != null &&
    patch.dailyLimits.studyDay == null &&
    patch.todayDailyLimits === undefined &&
    merged.todayDailyLimits == null &&
    dated?.studyDay != null
  ) {
    merged.todayDailyLimits = { ...dated, studyDay: dated.studyDay };
  }
  // A dated-layer edit supersedes a legacy dated override, not permanent limits.
  if (patch.todayDailyLimits !== undefined && merged.dailyLimits?.studyDay != null)
    delete merged.dailyLimits;
  applyField("desiredRetention");
  applyField("examDeadline");

  return merged;
}
