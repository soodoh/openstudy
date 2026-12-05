import {
  MAX_MANUAL_DUE_OFFSET_DAYS,
  type ParseSetDueDateSpecResult,
  parseSetDueDateSpec,
  type SchedulingState,
  type SetDueDateSpec,
  type StudyDay,
} from "@openstudy/domain";
import { deterministicUnitFloat } from "./fuzz";
import { addStudyDays } from "./study-day";

export {
  MAX_MANUAL_DUE_OFFSET_DAYS,
  type ParseSetDueDateSpecResult,
  parseSetDueDateSpec,
  type SetDueDateSpec,
};

const DEFAULT_MANUAL_DIFFICULTY = 5;

export interface PlanSetDueDateInput {
  readonly cardId: string;
  readonly scheduling: SchedulingState;
  readonly currentStudyDay: StudyDay;
  readonly now: number;
  readonly minOffsetDays: number;
  readonly maxOffsetDays: number;
  readonly updateInterval: boolean;
}

export interface PlanSetDueDateResult {
  readonly offsetDays: number;
  readonly dueDay: StudyDay;
  readonly nextScheduling: SchedulingState;
}

/**
 * Plans a manual `Set Due Date` update for one Card using deterministic per-Card spread for
 * `min-max` ranges and optional `!` interval/stability alignment (ADR-0006, ADR-0007).
 */
export function planSetDueDate(input: PlanSetDueDateInput): PlanSetDueDateResult {
  const { cardId, scheduling, currentStudyDay, now, minOffsetDays, maxOffsetDays, updateInterval } =
    input;

  if (
    !Number.isInteger(minOffsetDays) ||
    !Number.isInteger(maxOffsetDays) ||
    minOffsetDays < 0 ||
    maxOffsetDays < minOffsetDays ||
    maxOffsetDays > MAX_MANUAL_DUE_OFFSET_DAYS
  ) {
    throw new RangeError(`Invalid Set Due Date offset range [${minOffsetDays}, ${maxOffsetDays}].`);
  }

  let offsetDays = minOffsetDays;
  if (maxOffsetDays > minOffsetDays) {
    const seed = `set-due-date:${cardId}:${minOffsetDays}:${maxOffsetDays}:${currentStudyDay}`;
    const span = maxOffsetDays - minOffsetDays + 1;
    const picked = Math.floor(deterministicUnitFloat(seed) * span);
    offsetDays = Math.min(maxOffsetDays, minOffsetDays + picked);
  }

  const dueDay = addStudyDays(currentStudyDay, offsetDays);

  if (!updateInterval) {
    return {
      offsetDays,
      dueDay,
      nextScheduling: {
        ...scheduling,
        state: "review",
        dueAt: null,
        dueDay,
        stepIndex: null,
      },
    };
  }

  const alignedDays = Math.max(1, offsetDays);
  const nextDifficulty =
    scheduling.difficulty !== null && scheduling.difficulty >= 1
      ? scheduling.difficulty
      : DEFAULT_MANUAL_DIFFICULTY;

  return {
    offsetDays,
    dueDay,
    nextScheduling: {
      ...scheduling,
      state: "review",
      dueAt: null,
      dueDay,
      stepIndex: null,
      scheduledDays: alignedDays,
      stability: alignedDays,
      difficulty: nextDifficulty,
      lastReviewAt: now,
      lastReviewStudyDay: currentStudyDay,
    },
  };
}

export interface PlanResetCardInput {
  readonly scheduling: SchedulingState;
  readonly restoreNewPosition: boolean;
  readonly resetCounts: boolean;
  /** Assigned end-of-queue position used when `restoreNewPosition` is false. */
  readonly assignedNewPosition?: number;
}

/**
 * Plans a manual `Reset / Forget` update returning a Card back to `new`, clearing FSRS memory
 * parameters, due timing, and learning steps while optionally restoring `newPosition` and zeroing
 * `reps`/`lapses`. Historical Reviews are preserved at the command seam.
 */
export function planResetCard(input: PlanResetCardInput): SchedulingState {
  const { scheduling, restoreNewPosition, resetCounts, assignedNewPosition } = input;
  const nextNewPosition = restoreNewPosition
    ? scheduling.newPosition
    : assignedNewPosition !== undefined
      ? assignedNewPosition
      : scheduling.newPosition;

  return {
    ...scheduling,
    state: "new",
    dueAt: null,
    dueDay: null,
    stepIndex: null,
    stability: null,
    difficulty: null,
    scheduledDays: null,
    lastReviewAt: null,
    lastReviewStudyDay: null,
    newPosition: nextNewPosition,
    reps: resetCounts ? 0 : scheduling.reps,
    lapses: resetCounts ? 0 : scheduling.lapses,
  };
}
