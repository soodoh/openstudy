import type {
  Card,
  CardQueueState,
  DeckPresetConfig,
  ExamDeadline,
  LeechAction,
  ReviewRating,
  ReviewStateBeforeSnapshot,
  SchedulingState,
  StudyDay,
} from "@openstudy/domain";
import { calculateScheduleDays, type Grade, type IntervalCandidates } from "ts-fsrs";
import {
  clipFSRS6Parameters,
  computeDecayFactor,
  FSRS6Model,
  forgettingCurve,
  migrateFSRS6Parameters,
} from "ts-fsrs/models/fsrs-6";
import { evaluateLeech, selectEligibleSiblingsToBury, suspendCard } from "./effects";
import { computeFuzzedInterval, getActiveExamDeadlineLimit, type LoadByDayMap } from "./fuzz";
import { addStudyDays, diffStudyDays, getStudyDay, type StudyDayContext } from "./study-day";

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;
const MINUTES_PER_DAY = 1440;
const RATINGS: readonly ReviewRating[] = [1, 2, 3, 4];

export interface ScheduleContext {
  readonly now: number;
  readonly studyDayContext: StudyDayContext;
  readonly preset: DeckPresetConfig;
  readonly examDeadline?: ExamDeadline | null;
  readonly loadByDay?: LoadByDayMap;
  readonly enableFuzz?: boolean;
}

export interface RatingPreview {
  readonly rating: ReviewRating;
  readonly nextScheduling: SchedulingState;
  readonly reviewKind: "learn" | "review" | "relearn";
  readonly intervalKind: "intraday" | "interday";
  /** For intraday steps, exact delay in milliseconds; for interday schedules, null. */
  readonly delayMs: number | null;
  /** For interday cards (`review` or `DayLearn`), calendar Study Day interval; for intraday, null. */
  readonly intervalDays: number | null;
  readonly elapsedDays: number | null;
}

export type RatingPreviewMap = Readonly<Record<ReviewRating, RatingPreview>>;

export interface ScheduleReviewInput {
  readonly card: Pick<Card, "id" | "noteId" | "deckId" | "scheduling">;
  readonly rating: ReviewRating;
  readonly durationMs: number;
  readonly context: ScheduleContext;
  readonly siblings?: readonly Pick<
    Card,
    "id" | "noteId" | "deckId" | "scheduling" | "trashedAt"
  >[];
  readonly noteTags?: readonly string[];
}

export interface ScheduleReviewResult {
  readonly rating: ReviewRating;
  readonly reviewedAt: number;
  readonly studyDay: StudyDay;
  readonly kind: "learn" | "review" | "relearn";
  readonly durationMs: number;
  readonly cardStateBefore: CardQueueState;
  readonly scheduledDaysBefore: number | null;
  readonly elapsedDays: number | null;
  readonly stateBefore: ReviewStateBeforeSnapshot;
  readonly nextScheduling: SchedulingState;
  readonly buriedSiblingIds: readonly string[];
  readonly buriedUntilDay: StudyDay | null;
  readonly leechTriggered: boolean;
  readonly leechActionApplied: LeechAction | null;
  readonly addedLeechTag: boolean;
}

export function normalizeFsrsWeights(preset: DeckPresetConfig): number[] {
  return clipFSRS6Parameters(
    migrateFSRS6Parameters(preset.fsrsWeights),
    preset.relearningStepsMinutes.length,
    preset.enableShortTerm,
  );
}

export function createFsrsModel(preset: DeckPresetConfig) {
  return FSRS6Model.create({
    config: {
      weights: normalizeFsrsWeights(preset),
      enableShortTerm: preset.enableShortTerm,
      numRelearningSteps: preset.relearningStepsMinutes.length,
    },
    migrate: false,
    clip: false,
    check: true,
  });
}

function computeElapsedDays(
  scheduling: SchedulingState,
  now: number,
  currentStudyDay: StudyDay,
): number | null {
  if (scheduling.state === "new") {
    return null;
  }
  if (scheduling.lastReviewStudyDay !== null) {
    return Math.max(0, diffStudyDays(scheduling.lastReviewStudyDay, currentStudyDay));
  }
  if (scheduling.lastReviewAt !== null) {
    return Math.max(0, Math.floor((now - scheduling.lastReviewAt) / MS_PER_DAY));
  }
  return 0;
}

function resolveReviewKind(state: CardQueueState): "learn" | "review" | "relearn" {
  switch (state) {
    case "new":
    case "learning":
      return "learn";
    case "review":
      return "review";
    case "relearning":
      return "relearn";
  }
}

export function computeRawIntervalDays(
  stability: number,
  weights: readonly number[],
  desiredRetention: number,
): number {
  const { decay, factor } = computeDecayFactor(Array.from(weights));
  return (stability / factor) * (desiredRetention ** (1 / decay) - 1);
}

interface StepDecision {
  readonly mode: "step";
  readonly targetState: "learning" | "relearning";
  readonly delayMinutes: number;
  readonly nextStepIndex: number | null;
}

interface GraduateDecision {
  readonly mode: "graduate";
}

type RatingDecision = StepDecision | GraduateDecision;

function resolveStepDecision(
  cardState: CardQueueState,
  currentStepIndex: number | null,
  rating: ReviewRating,
  preset: DeckPresetConfig,
  rawIntervalDays: number,
): RatingDecision {
  if (cardState === "review") {
    if (rating !== 1) {
      return { mode: "graduate" };
    }
    const steps = preset.relearningStepsMinutes;
    const firstRelearnStep = steps[0];
    if (firstRelearnStep !== undefined) {
      return {
        mode: "step",
        targetState: "relearning",
        delayMinutes: firstRelearnStep,
        nextStepIndex: 0,
      };
    }
    if (preset.enableShortTerm && rawIntervalDays < 1) {
      return {
        mode: "step",
        targetState: "relearning",
        delayMinutes: Math.max(1, Math.round(rawIntervalDays * MINUTES_PER_DAY)),
        nextStepIndex: null,
      };
    }
    return { mode: "graduate" };
  }

  const targetState: "learning" | "relearning" =
    cardState === "relearning" ? "relearning" : "learning";
  const steps =
    targetState === "relearning" ? preset.relearningStepsMinutes : preset.learningStepsMinutes;

  // Empty steps: delegate short-term intraday scheduling directly to FSRS-6
  const firstStep = steps[0];
  if (firstStep === undefined) {
    if (preset.enableShortTerm && rawIntervalDays < 1) {
      return {
        mode: "step",
        targetState,
        delayMinutes: Math.max(1, Math.round(rawIntervalDays * MINUTES_PER_DAY)),
        nextStepIndex: null,
      };
    }
    return { mode: "graduate" };
  }

  // Easy always graduates immediately via FSRS-6
  if (rating === 4) {
    return { mode: "graduate" };
  }

  const stepIndex = cardState === "new" ? 0 : Math.max(0, currentStepIndex ?? 0);

  if (rating === 1) {
    return {
      mode: "step",
      targetState,
      delayMinutes: firstStep,
      nextStepIndex: 0,
    };
  }

  if (rating === 2) {
    if (stepIndex === 0) {
      const secondStep = steps[1];
      const hardMinutes =
        secondStep === undefined
          ? Math.min(firstStep * 1.5, firstStep + MINUTES_PER_DAY)
          : (firstStep + secondStep) / 2;
      return {
        mode: "step",
        targetState,
        delayMinutes: hardMinutes,
        nextStepIndex: 0,
      };
    }
    const clampedIndex = Math.min(stepIndex, steps.length - 1);
    const repeatMinutes = steps[clampedIndex] ?? firstStep;
    return {
      mode: "step",
      targetState,
      delayMinutes: repeatMinutes,
      nextStepIndex: clampedIndex,
    };
  }

  // rating === 3 (Good)
  const nextIndex = stepIndex + 1;
  const nextStepMinutes = steps[nextIndex];
  if (nextStepMinutes !== undefined) {
    return {
      mode: "step",
      targetState,
      delayMinutes: nextStepMinutes,
      nextStepIndex: nextIndex,
    };
  }

  return { mode: "graduate" };
}

function buildStepSchedule(
  baseScheduling: SchedulingState,
  decision: StepDecision,
  nextMemory: { readonly stability: number; readonly difficulty: number },
  nextReps: number,
  nextLapses: number,
  now: number,
  currentStudyDay: StudyDay,
  studyDayContext: StudyDayContext,
): {
  readonly nextScheduling: SchedulingState;
  readonly intervalKind: "intraday" | "interday";
  readonly delayMs: number | null;
  readonly intervalDays: number | null;
} {
  const delayMs = Math.max(1_000, Math.round(decision.delayMinutes * MS_PER_MINUTE));
  const candidateDueAt = now + delayMs;
  const candidateStudyDay = getStudyDay(candidateDueAt, studyDayContext);

  if (candidateStudyDay > currentStudyDay) {
    // Crossing daily rollover converts the step into interday DayLearn (`dueDay`).
    const intervalDays = Math.max(1, diffStudyDays(currentStudyDay, candidateStudyDay));
    return {
      nextScheduling: {
        ...baseScheduling,
        state: decision.targetState,
        dueAt: null,
        dueDay: candidateStudyDay,
        stepIndex: decision.nextStepIndex,
        stability: nextMemory.stability,
        difficulty: nextMemory.difficulty,
        reps: nextReps,
        lapses: nextLapses,
        scheduledDays: intervalDays,
        lastReviewAt: now,
        lastReviewStudyDay: currentStudyDay,
        buriedUntilDay: null,
        buryKind: null,
      },
      intervalKind: "interday",
      delayMs: null,
      intervalDays,
    };
  }

  return {
    nextScheduling: {
      ...baseScheduling,
      state: decision.targetState,
      dueAt: candidateDueAt,
      dueDay: null,
      stepIndex: decision.nextStepIndex,
      stability: nextMemory.stability,
      difficulty: nextMemory.difficulty,
      reps: nextReps,
      lapses: nextLapses,
      scheduledDays: 0,
      lastReviewAt: now,
      lastReviewStudyDay: currentStudyDay,
      buriedUntilDay: null,
      buryKind: null,
    },
    intervalKind: "intraday",
    delayMs,
    intervalDays: null,
  };
}

/**
 * Evaluates a Card's FSRS-6 Retrievability (`(0, 1]`) on `currentStudyDay` from its Stability,
 * Deck Preset decay weight, and elapsed Study Days since its last Review. Returns `null` when
 * the Card has no initialized memory state (e.g. `new`).
 */
export function computeRetrievability(
  scheduling: Pick<SchedulingState, "state" | "stability" | "lastReviewStudyDay">,
  preset: Pick<DeckPresetConfig, "fsrsWeights">,
  currentStudyDay: StudyDay,
): number | null {
  if (
    scheduling.state === "new" ||
    scheduling.stability === null ||
    !Number.isFinite(scheduling.stability) ||
    scheduling.stability <= 0
  ) {
    return null;
  }
  const migrated = migrateFSRS6Parameters(preset.fsrsWeights);
  const elapsedDays =
    scheduling.lastReviewStudyDay !== null
      ? Math.max(0, diffStudyDays(scheduling.lastReviewStudyDay, currentStudyDay))
      : 0;
  return forgettingCurve(migrated, elapsedDays, scheduling.stability);
}

function enforceMonotonicIntervals(
  intervals: readonly number[],
  maxInterval: number,
): readonly number[] {
  switch (intervals.length) {
    case 0:
      return [];
    case 1: {
      const tuple: IntervalCandidates = [intervals[0] ?? 1];
      return calculateScheduleDays(tuple, maxInterval);
    }
    case 2: {
      const tuple: IntervalCandidates = [intervals[0] ?? 1, intervals[1] ?? 1];
      return calculateScheduleDays(tuple, maxInterval);
    }
    case 3: {
      const tuple: IntervalCandidates = [intervals[0] ?? 1, intervals[1] ?? 1, intervals[2] ?? 1];
      return calculateScheduleDays(tuple, maxInterval);
    }
    default: {
      const tuple: IntervalCandidates = [
        intervals[0] ?? 1,
        intervals[1] ?? 1,
        intervals[2] ?? 1,
        intervals[3] ?? 1,
      ];
      return calculateScheduleDays(tuple, maxInterval);
    }
  }
}

/**
 * Computes deterministic next-interval previews for all 4 ratings (`1..4`) without mutating
 * the input Card. Uses `(card.id, card.scheduling.reps)` for deterministic fuzz seeding so
 * previews and committed reviews yield identical due timestamps and Study Days (ADR-0007).
 */
export function previewRatings(
  card: { readonly id: string; readonly scheduling: SchedulingState },
  context: ScheduleContext,
): RatingPreviewMap {
  const { now, studyDayContext, preset, examDeadline, loadByDay, enableFuzz } = context;
  const currentStudyDay = getStudyDay(now, studyDayContext);
  const model = createFsrsModel(preset);
  const scheduling = card.scheduling;
  const reviewKind = resolveReviewKind(scheduling.state);
  const elapsedDaysOrNull = computeElapsedDays(scheduling, now, currentStudyDay);
  const elapsedDays = elapsedDaysOrNull ?? 0;

  const memoryState =
    scheduling.state !== "new" &&
    scheduling.stability !== null &&
    scheduling.stability > 0 &&
    scheduling.difficulty !== null &&
    scheduling.difficulty >= 1
      ? { stability: scheduling.stability, difficulty: scheduling.difficulty }
      : null;

  const baseRetrievability =
    memoryState !== null ? model.forgettingCurve(memoryState, elapsedDays) : undefined;

  const perRatingMemory: Record<ReviewRating, { stability: number; difficulty: number }> = {
    1: { stability: 0, difficulty: 0 },
    2: { stability: 0, difficulty: 0 },
    3: { stability: 0, difficulty: 0 },
    4: { stability: 0, difficulty: 0 },
  };
  const perRatingRawDays: Record<ReviewRating, number> = { 1: 0, 2: 0, 3: 0, 4: 0 };
  const perRatingDecision: Record<ReviewRating, RatingDecision> = {
    1: { mode: "graduate" },
    2: { mode: "graduate" },
    3: { mode: "graduate" },
    4: { mode: "graduate" },
  };

  for (const rating of RATINGS) {
    const nextMem = model.step({
      memoryState,
      elapsedDays,
      rating: rating as Grade,
      retrievability: baseRetrievability,
    });
    perRatingMemory[rating] = nextMem;
    const rawDays = computeRawIntervalDays(
      nextMem.stability,
      model.config.weights,
      preset.desiredRetention,
    );
    perRatingRawDays[rating] = rawDays;
    perRatingDecision[rating] = resolveStepDecision(
      scheduling.state,
      scheduling.stepIndex,
      rating,
      preset,
      rawDays,
    );
  }

  // Compute fuzzed intervals for all ratings that graduate to interday `review`, then enforce monotonicity
  const graduatedRatings: ReviewRating[] = [];
  const rawGraduatedIntervals: number[] = [];
  const deadlineLimit = getActiveExamDeadlineLimit(currentStudyDay, examDeadline);

  for (const rating of RATINGS) {
    if (perRatingDecision[rating].mode === "graduate") {
      graduatedRatings.push(rating);
      const interval = computeFuzzedInterval({
        cardId: card.id,
        reps: scheduling.reps,
        rawIntervalDays: perRatingRawDays[rating],
        elapsedDays,
        maximumInterval: preset.maximumInterval,
        currentStudyDay,
        easyDays: preset.easyDays,
        loadByDay,
        examDeadline,
        enableFuzz,
      });
      rawGraduatedIntervals.push(interval);
    }
  }

  // Respect Exam Deadline as the upper bound during monotonic spacing so monotonicity never
  // pushes a higher rating past `deadline - margin`.
  const effectiveMaxCap = deadlineLimit
    ? Math.min(preset.maximumInterval, deadlineLimit.marginInterval)
    : preset.maximumInterval;

  const graduatedIntervalsByRating = new Map<ReviewRating, number>();
  if (rawGraduatedIntervals.length > 0) {
    const monotonic = enforceMonotonicIntervals(rawGraduatedIntervals, effectiveMaxCap);
    for (let i = 0; i < graduatedRatings.length; i += 1) {
      const r = graduatedRatings[i];
      const fallbackInterval = rawGraduatedIntervals[i];
      if (r !== undefined && fallbackInterval !== undefined) {
        graduatedIntervalsByRating.set(r, monotonic[i] ?? fallbackInterval);
      }
    }
  }

  const nextReps = scheduling.reps + 1;
  const previews = {} as Record<ReviewRating, RatingPreview>;

  for (const rating of RATINGS) {
    const isLapse = scheduling.state === "review" && rating === 1;
    const nextLapses = isLapse ? scheduling.lapses + 1 : scheduling.lapses;
    const nextMem = perRatingMemory[rating];
    const decision = perRatingDecision[rating];

    if (decision.mode === "step") {
      const built = buildStepSchedule(
        scheduling,
        decision,
        nextMem,
        nextReps,
        nextLapses,
        now,
        currentStudyDay,
        studyDayContext,
      );
      previews[rating] = {
        rating,
        nextScheduling: built.nextScheduling,
        reviewKind,
        intervalKind: built.intervalKind,
        delayMs: built.delayMs,
        intervalDays: built.intervalDays,
        elapsedDays: elapsedDaysOrNull,
      };
    } else {
      const intervalDays = Math.max(1, graduatedIntervalsByRating.get(rating) ?? 1);
      const dueDay = addStudyDays(currentStudyDay, intervalDays);
      const nextScheduling: SchedulingState = {
        ...scheduling,
        state: "review",
        dueAt: null,
        dueDay,
        stepIndex: null,
        stability: nextMem.stability,
        difficulty: nextMem.difficulty,
        reps: nextReps,
        lapses: nextLapses,
        scheduledDays: intervalDays,
        lastReviewAt: now,
        lastReviewStudyDay: currentStudyDay,
        buriedUntilDay: null,
        buryKind: null,
      };
      previews[rating] = {
        rating,
        nextScheduling,
        reviewKind,
        intervalKind: "interday",
        delayMs: null,
        intervalDays,
        elapsedDays: elapsedDaysOrNull,
      };
    }
  }

  return previews;
}

/**
 * Caps a raw review answer duration in milliseconds at `preset.maxAnswerSeconds * 1000`
 * and clamps negative/non-finite values to `0`.
 */
export function capReviewDurationMs(rawDurationMs: number, maxAnswerSeconds: number): number {
  if (!Number.isFinite(rawDurationMs) || rawDurationMs <= 0) {
    return 0;
  }
  const maxMs = Math.max(0, Math.round(maxAnswerSeconds * 1_000));
  return Math.min(Math.round(rawDurationMs), maxMs);
}

/**
 * Commits a single Card rating, returning the deterministic next `SchedulingState`,
 * ADR-0014 scalar Review fields, `stateBefore` undo snapshot, cross-deck sibling burial list,
 * and Leech evaluation outcome.
 */
export function scheduleReview(input: ScheduleReviewInput): ScheduleReviewResult {
  const { card, rating, durationMs, context, siblings, noteTags } = input;
  const currentStudyDay = getStudyDay(context.now, context.studyDayContext);
  const preview = previewRatings(card, context)[rating];
  const cappedDurationMs = capReviewDurationMs(durationMs, context.preset.maxAnswerSeconds);

  const buriedSiblingIds = siblings
    ? selectEligibleSiblingsToBury({
        reviewedCardId: card.id,
        noteId: card.noteId,
        siblings,
        preset: context.preset,
        currentStudyDay,
      })
    : [];

  const leech = evaluateLeech({
    cardStateBefore: card.scheduling.state,
    rating,
    nextLapses: preview.nextScheduling.lapses,
    leechThreshold: context.preset.leechThreshold,
    leechAction: context.preset.leechAction,
    noteTags,
  });

  const nextScheduling = leech.shouldSuspend
    ? suspendCard(preview.nextScheduling)
    : preview.nextScheduling;

  const stateBefore: ReviewStateBeforeSnapshot = {
    scheduling: { ...card.scheduling },
    buriedSiblingIds,
    addedLeechTag: leech.addedLeechTag,
  };

  return {
    rating,
    reviewedAt: context.now,
    studyDay: currentStudyDay,
    kind: preview.reviewKind,
    durationMs: cappedDurationMs,
    cardStateBefore: card.scheduling.state,
    scheduledDaysBefore: card.scheduling.scheduledDays,
    elapsedDays: preview.elapsedDays,
    stateBefore,
    nextScheduling,
    buriedSiblingIds,
    buriedUntilDay: buriedSiblingIds.length > 0 ? currentStudyDay : null,
    leechTriggered: leech.triggered,
    leechActionApplied: leech.actionApplied,
    addedLeechTag: leech.addedLeechTag,
  };
}
