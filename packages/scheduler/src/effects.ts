import {
  type BuryKind,
  type Card,
  type CardQueueState,
  canonicalizeTagKey,
  type DeckPresetConfig,
  type LeechAction,
  type Review,
  type ReviewRating,
  type SchedulingState,
  type StudyDay,
} from "@openstudy/domain";
import { compareStudyDays } from "./study-day";

export const LEECH_TAG = "leech";

export function isCardBuried(scheduling: SchedulingState, currentStudyDay: StudyDay): boolean {
  if (scheduling.buriedUntilDay === null) {
    return false;
  }
  return compareStudyDays(currentStudyDay, scheduling.buriedUntilDay) <= 0;
}

export function isInterdayLearningCard(scheduling: SchedulingState): boolean {
  return (
    (scheduling.state === "learning" || scheduling.state === "relearning") &&
    scheduling.dueDay !== null &&
    scheduling.dueAt === null
  );
}

export function isIntradayLearningCard(scheduling: SchedulingState): boolean {
  return (
    (scheduling.state === "learning" || scheduling.state === "relearning") &&
    scheduling.dueAt !== null
  );
}

export function buryCard(
  scheduling: SchedulingState,
  currentStudyDay: StudyDay,
  kind: BuryKind,
): SchedulingState {
  return {
    ...scheduling,
    buriedUntilDay: currentStudyDay,
    buryKind: kind,
  };
}

export function unburyCard(scheduling: SchedulingState): SchedulingState {
  return {
    ...scheduling,
    buriedUntilDay: null,
    buryKind: null,
  };
}

/**
 * Suspends a Card and clears any active burial per orthogonal Scheduling State rules.
 */
export function suspendCard(scheduling: SchedulingState): SchedulingState {
  return {
    ...scheduling,
    suspended: true,
    buriedUntilDay: null,
    buryKind: null,
  };
}

export function unsuspendCard(scheduling: SchedulingState): SchedulingState {
  return {
    ...scheduling,
    suspended: false,
  };
}

export interface SelectEligibleSiblingsInput {
  readonly reviewedCardId: string;
  readonly noteId: string;
  readonly siblings: readonly Pick<Card, "id" | "noteId" | "scheduling" | "trashedAt">[];
  readonly preset: Pick<
    DeckPresetConfig,
    "buryNewSiblings" | "buryReviewSiblings" | "buryInterdayLearningSiblings"
  >;
  readonly currentStudyDay: StudyDay;
}

/**
 * Selects all cross-deck Sibling Card IDs eligible for burial on `currentStudyDay`:
 * - Same `noteId`, different `id`, not trashed, not suspended, not in a Filtered Deck,
 *   and not already buried today (so undo will never unbury a previously-buried sibling).
 * - Respects `buryNewSiblings`, `buryReviewSiblings`, and `buryInterdayLearningSiblings`.
 * - NEVER buries intraday `learning` / `relearning` siblings.
 */
export function selectEligibleSiblingsToBury(input: SelectEligibleSiblingsInput): string[] {
  const { reviewedCardId, noteId, siblings, preset, currentStudyDay } = input;
  const eligible: string[] = [];

  for (const candidate of siblings) {
    if (candidate.id === reviewedCardId || candidate.noteId !== noteId) {
      continue;
    }
    if (candidate.trashedAt !== null) {
      continue;
    }
    const sched = candidate.scheduling;
    if (sched.suspended || sched.filteredDeckId !== null) {
      continue;
    }
    if (isCardBuried(sched, currentStudyDay)) {
      continue;
    }

    if (sched.state === "new") {
      if (preset.buryNewSiblings) {
        eligible.push(candidate.id);
      }
      continue;
    }

    if (sched.state === "review") {
      if (preset.buryReviewSiblings) {
        eligible.push(candidate.id);
      }
      continue;
    }

    if (isInterdayLearningCard(sched)) {
      if (preset.buryInterdayLearningSiblings) {
        eligible.push(candidate.id);
      }
    }
    // Intraday learning/relearning siblings are never buried.
  }

  eligible.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return eligible;
}

export interface EvaluateLeechInput {
  readonly cardStateBefore: CardQueueState;
  readonly rating: ReviewRating;
  readonly nextLapses: number;
  readonly leechThreshold: number;
  readonly leechAction: LeechAction;
  readonly noteTags?: readonly string[];
}

export interface LeechEvaluation {
  readonly triggered: boolean;
  readonly addedLeechTag: boolean;
  readonly actionApplied: LeechAction | null;
  readonly shouldSuspend: boolean;
}

/**
 * Evaluates Leech threshold & re-trigger rules (`max(1, floor(threshold / 2))`):
 * - Only triggers on `review` -> `Again` lapses when `leechThreshold > 0`.
 * - Idempotently determines whether the `leech` Tag is newly added to the Note.
 */
export function evaluateLeech(input: EvaluateLeechInput): LeechEvaluation {
  const isLapse = input.cardStateBefore === "review" && input.rating === 1;
  if (!isLapse || input.leechThreshold <= 0) {
    return {
      triggered: false,
      addedLeechTag: false,
      actionApplied: null,
      shouldSuspend: false,
    };
  }

  const retriggerCadence = Math.max(1, Math.floor(input.leechThreshold / 2));
  const triggered =
    input.nextLapses >= input.leechThreshold &&
    (input.nextLapses - input.leechThreshold) % retriggerCadence === 0;

  if (!triggered) {
    return {
      triggered: false,
      addedLeechTag: false,
      actionApplied: null,
      shouldSuspend: false,
    };
  }

  const alreadyHasLeechTag = (input.noteTags ?? []).some(
    (tag) => canonicalizeTagKey(tag) === LEECH_TAG,
  );

  return {
    triggered: true,
    addedLeechTag: !alreadyHasLeechTag,
    actionApplied: input.leechAction,
    shouldSuspend: input.leechAction === "suspend",
  };
}

export interface PlanReviewUndoInput {
  readonly review: Pick<Review, "id" | "cardId" | "undoneAt" | "stateBefore">;
  readonly undoneAt: number;
  readonly currentSiblings?: readonly Pick<Card, "id" | "scheduling">[];
}

export interface ReviewUndoPlan {
  readonly reviewId: string;
  readonly cardId: string | null;
  readonly undoneAt: number;
  readonly restoredScheduling: SchedulingState;
  readonly siblingIdsToUnbury: readonly string[];
  readonly removeLeechTag: boolean;
}

/**
 * Plans a soft-retracted Review Undo (ADR-0007): restores `stateBefore.scheduling`,
 * identifies affected siblings still bearing `buryKind === "sibling"` to unbury,
 * and signals removal of the `leech` Tag iff that Review added it.
 */
export function planReviewUndo(input: PlanReviewUndoInput): ReviewUndoPlan {
  const { review, undoneAt, currentSiblings } = input;
  if (review.undoneAt !== null) {
    throw new Error(`Review "${review.id}" has already been undone.`);
  }
  if (!review.stateBefore) {
    throw new Error(`Review "${review.id}" cannot be undone because it has no undo snapshot.`);
  }
  if (!Number.isFinite(undoneAt)) {
    throw new RangeError(`Invalid undoneAt timestamp "${undoneAt}".`);
  }

  let siblingIdsToUnbury: string[];
  if (currentSiblings) {
    const byId = new Map(currentSiblings.map((sib) => [sib.id, sib.scheduling]));
    siblingIdsToUnbury = review.stateBefore.buriedSiblingIds.filter(
      (id) => byId.get(id)?.buryKind === "sibling",
    );
  } else {
    siblingIdsToUnbury = [...review.stateBefore.buriedSiblingIds];
  }

  return {
    reviewId: review.id,
    cardId: review.cardId,
    undoneAt,
    restoredScheduling: { ...review.stateBefore.scheduling },
    siblingIdsToUnbury,
    removeLeechTag: review.stateBefore.addedLeechTag,
  };
}

/**
 * Pure helper removing the canonical `leech` Tag (case-insensitive) from a Note's tag list.
 */
export function removeLeechTagFromList(tags: readonly string[]): string[] {
  return tags.filter((tag) => canonicalizeTagKey(tag) !== LEECH_TAG);
}
