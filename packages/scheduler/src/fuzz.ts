import type { EasyDaysWeights, ExamDeadline, StudyDay } from "@openstudy/domain";
import { fnv1aMulberry32Rng, getFuzzRange } from "ts-fsrs";
import { addStudyDays, diffStudyDays, getStudyDayWeekday } from "./study-day";

export type LoadByDayMap = Readonly<Record<StudyDay, number>> | ReadonlyMap<StudyDay, number>;

export interface ComputeFuzzedIntervalInput {
  readonly cardId: string;
  readonly reps: number;
  readonly rawIntervalDays: number;
  readonly elapsedDays: number;
  readonly maximumInterval: number;
  readonly currentStudyDay: StudyDay;
  readonly easyDays: EasyDaysWeights;
  readonly loadByDay?: LoadByDayMap;
  readonly examDeadline?: ExamDeadline | null;
  readonly enableFuzz?: boolean;
}

const SCORE_EPSILON = 1e-9;

function getLoadForDay(loadByDay: LoadByDayMap | undefined, day: StudyDay): number {
  if (!loadByDay) {
    return 0;
  }
  if (loadByDay instanceof Map) {
    const value = loadByDay.get(day);
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
  }
  const value = (loadByDay as Readonly<Record<string, number | undefined>>)[day];
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function hasCustomEasyDays(easyDays: EasyDaysWeights): boolean {
  return (
    easyDays.sun !== 1 ||
    easyDays.mon !== 1 ||
    easyDays.tue !== 1 ||
    easyDays.wed !== 1 ||
    easyDays.thu !== 1 ||
    easyDays.fri !== 1 ||
    easyDays.sat !== 1
  );
}

/**
 * Derives a deterministic fuzz RNG seed strictly from `(cardId, reps)` with zero timestamps
 * or floating-point inputs (ADR-0007).
 */
export function createFuzzSeed(cardId: string, reps: number): string {
  if (!Number.isInteger(reps) || reps < 0) {
    throw new RangeError(`reps must be a non-negative integer, received ${reps}.`);
  }
  return `${cardId}:${reps}`;
}

/**
 * Produces a deterministic float in `[0, 1)` from an arbitrary string seed using `ts-fsrs`'s
 * FNV-1a + Mulberry32 PRNG.
 */
export function deterministicUnitFloat(seed: string): number {
  return fnv1aMulberry32Rng(seed)();
}

/**
 * Computes the latest allowed review interval (in Study Days) before an active future Exam Deadline,
 * or `null` if no deadline is active (including once the target date has arrived or passed).
 */
export function getActiveExamDeadlineLimit(
  currentStudyDay: StudyDay,
  examDeadline: ExamDeadline | null | undefined,
): { readonly marginInterval: number; readonly cappedInterval: number } | null {
  if (!examDeadline) {
    return null;
  }
  const daysUntilTarget = diffStudyDays(currentStudyDay, examDeadline.targetDate);
  if (daysUntilTarget <= 0) {
    return null;
  }
  const latestAllowedDay = addStudyDays(examDeadline.targetDate, -examDeadline.leadTimeDays);
  const daysUntilMargin = diffStudyDays(currentStudyDay, latestAllowedDay);
  const marginInterval = Math.max(1, daysUntilMargin);
  const halfwayInterval = Math.max(1, Math.floor(daysUntilTarget / 2));
  const cappedInterval = Math.max(1, Math.min(halfwayInterval, marginInterval));
  return { marginInterval, cappedInterval };
}

/**
 * Caps a candidate interday review interval to an active future Exam Deadline using Etude's
 * `min(now + (deadline - now) / 2, deadline - margin)` rule. Silently deactivates once the
 * target date is reached or passed without mutating FSRS `(S, D)`.
 */
export function capIntervalToExamDeadline(
  intervalDays: number,
  currentStudyDay: StudyDay,
  examDeadline: ExamDeadline | null | undefined,
): number {
  const limit = getActiveExamDeadlineLimit(currentStudyDay, examDeadline);
  if (!limit) {
    return intervalDays;
  }
  if (intervalDays > limit.marginInterval) {
    return limit.cappedInterval;
  }
  return intervalDays;
}

/**
 * Applies deterministic `(cardId, reps)` FSRS fuzzing, Easy Days weekday load-balancing (`>= 3d`),
 * and Exam Deadline capping (with Exam Deadline strictly winning over Easy Days).
 */
export function computeFuzzedInterval(input: ComputeFuzzedIntervalInput): number {
  const enableFuzz = input.enableFuzz ?? true;
  const maxAllowed = Math.max(1, Math.floor(input.maximumInterval));
  const clampedRaw = Math.min(Math.max(input.rawIntervalDays, 1), maxAllowed);

  const deadlineLimit = getActiveExamDeadlineLimit(input.currentStudyDay, input.examDeadline);
  const roundedBase = Math.min(Math.max(1, Math.round(clampedRaw)), maxAllowed);

  // If the uncapped base interval already exceeds deadline - margin, cap strictly to deadline first.
  if (deadlineLimit && roundedBase > deadlineLimit.marginInterval) {
    return Math.min(deadlineLimit.cappedInterval, maxAllowed);
  }

  // Intervals under 2.5 days (or when fuzzing is explicitly disabled) do not receive a fuzz window.
  if (!enableFuzz || clampedRaw < 2.5) {
    return roundedBase;
  }

  const effectiveMaxForWindow = deadlineLimit
    ? Math.min(maxAllowed, deadlineLimit.marginInterval)
    : maxAllowed;

  const { minInterval, maxInterval } = getFuzzRange(
    clampedRaw,
    input.elapsedDays,
    effectiveMaxForWindow,
  );
  const boundedMin = Math.min(minInterval, effectiveMaxForWindow);
  const boundedMax = Math.min(maxInterval, effectiveMaxForWindow);

  const seed = createFuzzSeed(input.cardId, input.reps);
  const rngValue = deterministicUnitFloat(seed);

  if (boundedMin >= boundedMax) {
    return boundedMin;
  }

  const applyEasyDays =
    clampedRaw >= 3 && (input.loadByDay !== undefined || hasCustomEasyDays(input.easyDays));

  if (!applyEasyDays) {
    return Math.floor(rngValue * (boundedMax - boundedMin + 1) + boundedMin);
  }

  // Easy Days: pick candidate day minimizing `(projectedDueOnDay) / weekdayWeight`
  // with deterministic tie-breaking via the card's `(cardId, reps)` fuzz seed.
  const candidates: Array<{
    readonly interval: number;
    readonly score: number;
    readonly projectedLoad: number;
  }> = [];

  let bestScore = Number.POSITIVE_INFINITY;
  for (let ivl = boundedMin; ivl <= boundedMax; ivl += 1) {
    const candidateDay = addStudyDays(input.currentStudyDay, ivl);
    const weekday = getStudyDayWeekday(candidateDay);
    const weight = input.easyDays[weekday];
    const projectedLoad = getLoadForDay(input.loadByDay, candidateDay) + 1;
    const score = weight > 0 ? projectedLoad / weight : Number.POSITIVE_INFINITY;
    candidates.push({ interval: ivl, score, projectedLoad });
    if (score < bestScore) {
      bestScore = score;
    }
  }

  let tied: number[];
  if (Number.isFinite(bestScore)) {
    tied = candidates
      .filter((c) => Math.abs(c.score - bestScore) <= SCORE_EPSILON)
      .map((c) => c.interval);
  } else {
    // Every candidate day in the window has weight 0.0 -> fall back to lowest raw projected load.
    let minLoad = Number.POSITIVE_INFINITY;
    for (const c of candidates) {
      if (c.projectedLoad < minLoad) {
        minLoad = c.projectedLoad;
      }
    }
    tied = candidates.filter((c) => c.projectedLoad === minLoad).map((c) => c.interval);
  }

  const pickedIndex = Math.min(tied.length - 1, Math.floor(rngValue * tied.length));
  return tied[pickedIndex] ?? boundedMin;
}
