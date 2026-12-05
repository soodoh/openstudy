import type {
  DeckPresetConfig,
  RescheduleMode,
  Review,
  SchedulingState,
  StudyDay,
} from "@openstudy/domain";
import type { Grade } from "ts-fsrs";
import { computeRawIntervalDays, createFsrsModel } from "./fsrs";
import { computeFuzzedInterval } from "./fuzz";
import {
  type EffectiveDeckConfig,
  resolveEffectiveDeckConfig,
  type SchedulerDeckInput,
  type SchedulerPresetInput,
} from "./presets";
import type { SchedulerCardInput } from "./queue";
import {
  addStudyDays,
  compareStudyDays,
  diffStudyDays,
  getStudyDay,
  type StudyDayContext,
} from "./study-day";

const MEMORY_EPSILON = 1e-6;

export type RescheduleReviewHistoryEntry = Pick<
  Review,
  "id" | "cardId" | "reviewedAt" | "studyDay" | "kind" | "rating" | "cardStateBefore" | "undoneAt"
> & { readonly imported?: boolean };

export interface PlanBulkRescheduleInput {
  readonly presetId: string;
  readonly mode: RescheduleMode;
  readonly decks: readonly SchedulerDeckInput[];
  readonly presets: readonly SchedulerPresetInput[];
  readonly cards: readonly SchedulerCardInput[];
  readonly now: number;
  readonly studyDayContext: StudyDayContext;
  /** Optional preset config override for previewing unsaved edits without mutating saved presets. */
  readonly configOverride?: DeckPresetConfig;
  /** Non-undone (or full) Review history grouped by `cardId`, used when `mode === "replay_history"`. */
  readonly reviewsByCardId?: ReadonlyMap<string, readonly RescheduleReviewHistoryEntry[]>;
  readonly enableFuzz?: boolean;
}

export interface BulkRescheduleCardChange {
  readonly cardId: string;
  readonly homeDeckId: string;
  readonly previousScheduling: SchedulingState;
  readonly nextScheduling: SchedulingState;
  readonly oldDueDay: StudyDay | null;
  readonly newDueDay: StudyDay | null;
  readonly shiftDays: number | null;
  readonly oldIntervalDays: number | null;
  readonly newIntervalDays: number | null;
  readonly elapsedDays: number | null;
}

export interface BulkReschedulePlan {
  readonly presetId: string;
  readonly mode: RescheduleMode;
  readonly studyDay: StudyDay;
  readonly totalEvaluatedCount: number;
  readonly affectedCount: number;
  readonly movedEarlierCount: number;
  readonly movedLaterCount: number;
  readonly becameDueTodayOrOverdueCount: number;
  readonly unchangedDueDateCount: number;
  readonly averageShiftDays: number;
  readonly changes: readonly BulkRescheduleCardChange[];
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isReplayableRatingReview(entry: RescheduleReviewHistoryEntry): boolean {
  if (entry.undoneAt !== null || entry.rating === null) {
    return false;
  }
  return entry.kind === "learn" || entry.kind === "review" || entry.kind === "relearn";
}

function replayCardMemoryState(
  history: readonly RescheduleReviewHistoryEntry[],
  preset: DeckPresetConfig,
): {
  readonly stability: number;
  readonly difficulty: number;
  readonly lastReviewStudyDay: StudyDay;
  readonly lastReviewAt: number;
} | null {
  const ordered = history
    .filter((entry) => entry.undoneAt === null && entry.cardId !== null)
    .sort((a, b) => {
      if (a.reviewedAt !== b.reviewedAt) {
        return a.reviewedAt - b.reviewedAt;
      }
      return compareStrings(a.id, b.id);
    });

  if (ordered.length === 0) {
    return null;
  }

  const model = createFsrsModel(preset);
  let memoryState: { stability: number; difficulty: number } | null = null;
  let prevStudyDay: StudyDay | null = null;
  let lastReviewAt = 0;
  let knownBeginning = false;
  let truncated = false;

  for (const rev of ordered) {
    // Any non-undone Review starting from "new" marks a fresh learning lifecycle (e.g. after Reset / Forget).
    if (rev.cardStateBefore === "new") {
      memoryState = null;
      prevStudyDay = null;
      // An imported reset marks a boundary, but does not prove the first grade after it was retained.
      knownBeginning = !rev.imported || rev.rating !== null;
      truncated = false;
    }
    if (!isReplayableRatingReview(rev)) {
      continue;
    }
    const rating = rev.rating;
    if (rating === null) {
      continue;
    }
    // Imported partial history was already seeded at import; bulk replay must not
    // replace that memory with an unseeded replay of the same truncated timeline.
    if (!knownBeginning && rev.imported) truncated = true;
    knownBeginning = true;
    if (truncated) continue;
    const elapsedDays =
      prevStudyDay !== null ? Math.max(0, diffStudyDays(prevStudyDay, rev.studyDay)) : 0;
    const retrievability =
      memoryState !== null ? model.forgettingCurve(memoryState, elapsedDays) : undefined;
    memoryState = model.step({
      memoryState,
      elapsedDays,
      rating: rating as Grade,
      retrievability,
    });
    prevStudyDay = rev.studyDay;
    lastReviewAt = rev.reviewedAt;
  }

  if (!memoryState || !prevStudyDay) {
    return null;
  }

  return {
    stability: memoryState.stability,
    difficulty: memoryState.difficulty,
    lastReviewStudyDay: prevStudyDay,
    lastReviewAt,
  };
}

function hasMaterialChange(prev: SchedulingState, next: SchedulingState): boolean {
  if (prev.dueDay !== next.dueDay || prev.scheduledDays !== next.scheduledDays) {
    return true;
  }
  if ((prev.stability === null) !== (next.stability === null)) {
    return true;
  }
  if (
    prev.stability !== null &&
    next.stability !== null &&
    Math.abs(prev.stability - next.stability) > MEMORY_EPSILON
  ) {
    return true;
  }
  if ((prev.difficulty === null) !== (next.difficulty === null)) {
    return true;
  }
  if (
    prev.difficulty !== null &&
    next.difficulty !== null &&
    Math.abs(prev.difficulty - next.difficulty) > MEMORY_EPSILON
  ) {
    return true;
  }
  return false;
}

/**
 * Deterministically plans an opt-in bulk reschedule for active Cards belonging to Decks assigned
 * to `presetId`:
 * - `"memory_state"`: recomputes due dates from each review Card's current `(S, D, lastReviewAt)`
 *   using effective desiredRetention, maximumInterval, Easy Days, and Exam Deadline.
 * - `"replay_history"`: replays non-undone rating Review history through FSRS-6 with updated
 *   `fsrsWeights` to recompute `(S, D)` and recalculates due dates for review Cards.
 */
export function planBulkReschedule(input: PlanBulkRescheduleInput): BulkReschedulePlan {
  const currentStudyDay = getStudyDay(input.now, input.studyDayContext);
  const activeDecks = input.decks.filter((deck) => deck.trashedAt === null);
  const activeDecksById = new Map(activeDecks.map((deck) => [deck.id, deck]));

  const presetsById = new Map<string, SchedulerPresetInput>();
  for (const preset of input.presets) {
    presetsById.set(
      preset.id,
      preset.id === input.presetId && input.configOverride
        ? { id: preset.id, config: input.configOverride }
        : preset,
    );
  }

  if (!presetsById.has(input.presetId)) {
    throw new Error(`Deck Preset "${input.presetId}" not found.`);
  }

  const targetDeckIds = new Set<string>();
  const effectiveByDeckId = new Map<string, EffectiveDeckConfig>();
  for (const deck of activeDecks) {
    if (deck.presetId === input.presetId) {
      targetDeckIds.add(deck.id);
      effectiveByDeckId.set(
        deck.id,
        resolveEffectiveDeckConfig(deck.id, activeDecksById, presetsById, currentStudyDay),
      );
    }
  }

  // Working day-load map seeded from all active non-suspended Cards across the Collection so
  // Easy Days load-balances rescheduled Cards smoothly without clumping them onto one day.
  const workingLoadByDay = new Map<StudyDay, number>();
  for (const card of input.cards) {
    if (card.trashedAt !== null || card.scheduling.suspended) {
      continue;
    }
    const dueDay = card.scheduling.dueDay;
    if (dueDay !== null) {
      workingLoadByDay.set(dueDay, (workingLoadByDay.get(dueDay) ?? 0) + 1);
    }
  }

  const candidateCards = input.cards
    .filter((card) => {
      if (card.trashedAt !== null || !targetDeckIds.has(card.deckId)) {
        return false;
      }
      const sched = card.scheduling;
      if (sched.suspended || sched.filteredDeckId !== null || sched.state === "new") {
        return false;
      }
      if (input.mode === "memory_state") {
        return sched.state === "review";
      }
      return true;
    })
    .sort((a, b) => compareStrings(a.id, b.id));

  const changes: BulkRescheduleCardChange[] = [];
  let totalEvaluatedCount = 0;
  let movedEarlierCount = 0;
  let movedLaterCount = 0;
  let becameDueTodayOrOverdueCount = 0;
  let unchangedDueDateCount = 0;
  let totalShiftDays = 0;
  let shiftedDueDateCount = 0;

  for (const card of candidateCards) {
    const effective = effectiveByDeckId.get(card.deckId);
    if (!effective) {
      continue;
    }

    const prev = card.scheduling;
    let nextStability = prev.stability;
    let nextDifficulty = prev.difficulty;
    let baseStudyDay: StudyDay | null =
      prev.lastReviewStudyDay ??
      (prev.lastReviewAt !== null ? getStudyDay(prev.lastReviewAt, input.studyDayContext) : null);

    if (input.mode === "replay_history") {
      const history = input.reviewsByCardId?.get(card.id);
      if (history && history.length > 0) {
        const replayed = replayCardMemoryState(history, effective.preset);
        if (replayed) {
          nextStability = replayed.stability;
          nextDifficulty = replayed.difficulty;
          baseStudyDay = replayed.lastReviewStudyDay;
        }
      }
    }

    if (prev.state === "review") {
      if (
        nextStability === null ||
        !Number.isFinite(nextStability) ||
        nextStability <= 0 ||
        baseStudyDay === null
      ) {
        continue;
      }

      totalEvaluatedCount += 1;

      // Temporarily remove this card's existing dueDay from the load map before choosing its new day
      if (prev.dueDay !== null) {
        const existingLoad = workingLoadByDay.get(prev.dueDay) ?? 0;
        if (existingLoad > 0) {
          workingLoadByDay.set(prev.dueDay, existingLoad - 1);
        }
      }

      const model = createFsrsModel(effective.preset);
      const rawDays = computeRawIntervalDays(
        nextStability,
        model.config.weights,
        effective.preset.desiredRetention,
      );
      const elapsedForFuzz = Math.max(0, Math.round(prev.scheduledDays ?? 0));
      const newIntervalDays = computeFuzzedInterval({
        cardId: card.id,
        reps: prev.reps,
        rawIntervalDays: rawDays,
        elapsedDays: elapsedForFuzz,
        maximumInterval: effective.preset.maximumInterval,
        currentStudyDay: baseStudyDay,
        easyDays: effective.preset.easyDays,
        loadByDay: workingLoadByDay,
        examDeadline: effective.examDeadline,
        enableFuzz: input.enableFuzz,
      });

      const newDueDay = addStudyDays(baseStudyDay, newIntervalDays);
      workingLoadByDay.set(newDueDay, (workingLoadByDay.get(newDueDay) ?? 0) + 1);

      const nextScheduling: SchedulingState = {
        ...prev,
        stability: nextStability,
        difficulty: nextDifficulty,
        scheduledDays: newIntervalDays,
        dueDay: newDueDay,
        dueAt: null,
      };

      if (!hasMaterialChange(prev, nextScheduling)) {
        continue;
      }

      const shiftDays = prev.dueDay !== null ? diffStudyDays(prev.dueDay, newDueDay) : null;
      if (shiftDays !== null) {
        if (shiftDays < 0) {
          movedEarlierCount += 1;
        } else if (shiftDays > 0) {
          movedLaterCount += 1;
        } else {
          unchangedDueDateCount += 1;
        }
        totalShiftDays += shiftDays;
        shiftedDueDateCount += 1;

        if (
          prev.dueDay !== null &&
          compareStudyDays(prev.dueDay, currentStudyDay) > 0 &&
          compareStudyDays(newDueDay, currentStudyDay) <= 0
        ) {
          becameDueTodayOrOverdueCount += 1;
        }
      } else {
        unchangedDueDateCount += 1;
      }

      const elapsedDays = Math.max(0, diffStudyDays(baseStudyDay, currentStudyDay));
      changes.push({
        cardId: card.id,
        homeDeckId: card.deckId,
        previousScheduling: { ...prev },
        nextScheduling,
        oldDueDay: prev.dueDay,
        newDueDay,
        shiftDays,
        oldIntervalDays: prev.scheduledDays,
        newIntervalDays,
        elapsedDays,
      });
    } else if (input.mode === "replay_history") {
      // Learning/relearning cards in replay mode only refresh (S, D) without disrupting active steps
      if (nextStability === null || nextDifficulty === null) {
        continue;
      }
      totalEvaluatedCount += 1;
      const nextScheduling: SchedulingState = {
        ...prev,
        stability: nextStability,
        difficulty: nextDifficulty,
      };
      if (!hasMaterialChange(prev, nextScheduling)) {
        continue;
      }
      unchangedDueDateCount += 1;
      const elapsedDays =
        baseStudyDay !== null ? Math.max(0, diffStudyDays(baseStudyDay, currentStudyDay)) : null;
      changes.push({
        cardId: card.id,
        homeDeckId: card.deckId,
        previousScheduling: { ...prev },
        nextScheduling,
        oldDueDay: prev.dueDay,
        newDueDay: prev.dueDay,
        shiftDays: 0,
        oldIntervalDays: prev.scheduledDays,
        newIntervalDays: prev.scheduledDays,
        elapsedDays,
      });
    }
  }

  const averageShiftDays =
    shiftedDueDateCount > 0 ? Number((totalShiftDays / shiftedDueDateCount).toFixed(1)) : 0;

  return {
    presetId: input.presetId,
    mode: input.mode,
    studyDay: currentStudyDay,
    totalEvaluatedCount,
    affectedCount: changes.length,
    movedEarlierCount,
    movedLaterCount,
    becameDueTodayOrOverdueCount,
    unchangedDueDateCount,
    averageShiftDays,
    changes,
  };
}
