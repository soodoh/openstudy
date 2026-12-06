import type { StudyDay } from "@openstudy/domain";
import { addStudyDays, diffStudyDays } from "@openstudy/scheduler";

export const FUTURE_DUE_HORIZONS = [
  { value: "30", label: "30d", lastOffset: 30 },
  { value: "90", label: "90d", lastOffset: 90 },
  { value: "365", label: "365d", lastOffset: 365 },
  { value: "all", label: "All", lastOffset: null },
] as const;

type FutureDueHorizon = (typeof FUTURE_DUE_HORIZONS)[number];

export interface FutureDueRange {
  readonly currentStudyDay: StudyDay;
  readonly lastStudyDay: StudyDay;
  readonly lastOffset: number;
}

export function getFutureDueRange(
  currentStudyDay: StudyDay,
  horizon: FutureDueHorizon,
  latestStudyDay: StudyDay,
): FutureDueRange {
  // A forward horizon has Day 0 plus N days ahead, including the last day.
  const lastOffset =
    horizon.lastOffset ?? Math.max(0, diffStudyDays(currentStudyDay, latestStudyDay));
  return { currentStudyDay, lastOffset, lastStudyDay: addStudyDays(currentStudyDay, lastOffset) };
}

export function getFutureDueOffset(range: FutureDueRange, studyDay: StudyDay): number | null {
  if (studyDay < range.currentStudyDay || studyDay > range.lastStudyDay) return null;
  return diffStudyDays(range.currentStudyDay, studyDay);
}
