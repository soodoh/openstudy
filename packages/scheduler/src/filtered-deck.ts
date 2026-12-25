import type {
  Card,
  CardQueueState,
  DeckPresetConfig,
  FilteredDeck,
  FilteredDeckSortOrder,
  LeechAction,
  ReviewRating,
  ReviewStateBeforeSnapshot,
  SchedulingState,
  StudyDay,
} from "@openstudy/domain";
import { isCardBuried, isIntradayLearningCard } from "./effects";
import {
  capReviewDurationMs,
  computeRetrievability,
  previewRatings,
  type ScheduleContext,
  scheduleReview,
} from "./fsrs";
import { deterministicUnitFloat } from "./fuzz";
import type { DeckStudyCounts, SchedulerCardInput, StudyQueueItem } from "./queue";
import { compareStudyDays, getStudyDay, type StudyDayContext } from "./study-day";

const MS_PER_MINUTE = 60_000;
const RATINGS: readonly ReviewRating[] = [1, 2, 3, 4];

export interface FilteredDeckCandidateCard extends SchedulerCardInput {
  readonly createdAt: number;
}

export interface SortFilteredDeckCandidatesOptions {
  readonly currentStudyDay: StudyDay;
  readonly presetByDeckId?: ReadonlyMap<string, Pick<DeckPresetConfig, "fsrsWeights">>;
  readonly fallbackPreset: Pick<DeckPresetConfig, "fsrsWeights">;
  readonly randomSeed: string;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareDueOrder(
  a: FilteredDeckCandidateCard,
  b: FilteredDeckCandidateCard,
  currentStudyDay: StudyDay,
): number {
  const rank = (card: FilteredDeckCandidateCard): number => {
    const state = card.scheduling.state;
    if (state === "learning" || state === "relearning") return 0;
    if (state === "review") return 1;
    return 2; // new
  };
  const rDiff = rank(a) - rank(b);
  if (rDiff !== 0) return rDiff;

  if (a.scheduling.state === "new" && b.scheduling.state === "new") {
    const posDiff = a.scheduling.newPosition - b.scheduling.newPosition;
    return posDiff !== 0 ? posDiff : compareStrings(a.id, b.id);
  }

  if (a.scheduling.dueDay !== null && b.scheduling.dueDay !== null) {
    const dayDiff = compareStudyDays(a.scheduling.dueDay, b.scheduling.dueDay);
    if (dayDiff !== 0) return dayDiff;
  } else if (a.scheduling.dueDay !== null) {
    return -1;
  } else if (b.scheduling.dueDay !== null) {
    return 1;
  }

  const atA = a.scheduling.dueAt ?? Number.POSITIVE_INFINITY;
  const atB = b.scheduling.dueAt ?? Number.POSITIVE_INFINITY;
  if (atA !== atB) return atA - atB;

  const dayFallbackA = a.scheduling.dueDay ?? currentStudyDay;
  const dayFallbackB = b.scheduling.dueDay ?? currentStudyDay;
  const fallbackDiff = compareStudyDays(dayFallbackA, dayFallbackB);
  return fallbackDiff !== 0 ? fallbackDiff : compareStrings(a.id, b.id);
}

/**
 * Deterministically sorts candidate Cards for a single Filtered Deck filter according to
 * `FilteredDeckSortOrder`. Never mutates the input array.
 */
export function sortFilteredDeckCandidates<T extends FilteredDeckCandidateCard>(
  candidates: readonly T[],
  order: FilteredDeckSortOrder,
  options: SortFilteredDeckCandidatesOptions,
): T[] {
  const copy = [...candidates];
  const retrievabilityCache = new Map<string, number | null>();

  const getRetrievability = (card: T): number | null => {
    if (retrievabilityCache.has(card.id)) {
      return retrievabilityCache.get(card.id) ?? null;
    }
    const preset = options.presetByDeckId?.get(card.deckId) ?? options.fallbackPreset;
    const r = computeRetrievability(card.scheduling, preset, options.currentStudyDay);
    retrievabilityCache.set(card.id, r);
    return r;
  };

  copy.sort((a, b) => {
    switch (order) {
      case "order_due":
        return compareDueOrder(a, b, options.currentStudyDay);

      case "oldest_seen_first": {
        const seenA = a.scheduling.lastReviewAt ?? 0;
        const seenB = b.scheduling.lastReviewAt ?? 0;
        if (seenA !== seenB) return seenA - seenB;
        return compareStrings(a.id, b.id);
      }

      case "random": {
        const keyA = deterministicUnitFloat(`filtered:${options.randomSeed}:${a.id}`);
        const keyB = deterministicUnitFloat(`filtered:${options.randomSeed}:${b.id}`);
        return keyA !== keyB ? keyA - keyB : compareStrings(a.id, b.id);
      }

      case "increasing_intervals": {
        const ivlA = a.scheduling.scheduledDays ?? 0;
        const ivlB = b.scheduling.scheduledDays ?? 0;
        if (ivlA !== ivlB) return ivlA - ivlB;
        return compareDueOrder(a, b, options.currentStudyDay);
      }

      case "decreasing_intervals": {
        const ivlA = a.scheduling.scheduledDays ?? 0;
        const ivlB = b.scheduling.scheduledDays ?? 0;
        if (ivlA !== ivlB) return ivlB - ivlA;
        return compareDueOrder(a, b, options.currentStudyDay);
      }

      case "most_lapses": {
        if (a.scheduling.lapses !== b.scheduling.lapses) {
          return b.scheduling.lapses - a.scheduling.lapses;
        }
        if (a.scheduling.reps !== b.scheduling.reps) {
          return b.scheduling.reps - a.scheduling.reps;
        }
        return compareStrings(a.id, b.id);
      }

      case "order_added": {
        if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
        if (a.scheduling.newPosition !== b.scheduling.newPosition) {
          return a.scheduling.newPosition - b.scheduling.newPosition;
        }
        return compareStrings(a.id, b.id);
      }

      case "latest_added_first": {
        if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
        return compareStrings(a.id, b.id);
      }

      case "relative_overdueness": {
        const rA = getRetrievability(a);
        const rB = getRetrievability(b);
        if (rA === null && rB === null) {
          return compareDueOrder(a, b, options.currentStudyDay);
        }
        if (rA === null) return 1;
        if (rB === null) return -1;
        if (rA !== rB) return rA - rB;
        return compareStrings(a.id, b.id);
      }

      default: {
        const exhaustive: never = order;
        return exhaustive;
      }
    }
  });

  return copy;
}

export interface BuildFilteredDeckQueueInput {
  readonly filteredDeck: Pick<FilteredDeck, "id" | "reschedule">;
  readonly cards: readonly SchedulerCardInput[];
  readonly activeDeckIds: ReadonlySet<string>;
  readonly now: number;
  readonly studyDayContext: StudyDayContext;
  readonly learnAheadMinutes?: number;
  readonly includeWaitingLearning?: boolean;
}

export interface FilteredDeckQueueResult {
  readonly filteredDeckId: string;
  readonly studyDay: StudyDay;
  readonly items: readonly StudyQueueItem[];
  readonly nextCardId: string | null;
  readonly counts: DeckStudyCounts;
  readonly totalCardsInFilteredDeck: number;
  readonly nextWaitingLearningDueAt: number | null;
  readonly waitingLearningCardIds: readonly string[];
}

function compareByFilteredOrder(a: SchedulerCardInput, b: SchedulerCardInput): number {
  const orderA = a.scheduling.filteredOrder ?? Number.MAX_SAFE_INTEGER;
  const orderB = b.scheduling.filteredOrder ?? Number.MAX_SAFE_INTEGER;
  if (orderA !== orderB) return orderA - orderB;
  return compareStrings(a.id, b.id);
}

/**
 * Builds the deterministic active study queue for a materialised Filtered Deck in either
 * `Reschedule` or `Cram` mode.
 */
export function buildFilteredDeckQueue(
  input: BuildFilteredDeckQueueInput,
): FilteredDeckQueueResult {
  const currentStudyDay = getStudyDay(input.now, input.studyDayContext);
  const learnAheadCutoff = input.now + (input.learnAheadMinutes ?? 20) * MS_PER_MINUTE;

  const eligible: SchedulerCardInput[] = [];
  let totalCardsInFilteredDeck = 0;
  for (const card of input.cards) {
    if (card.trashedAt !== null) continue;
    if (!input.activeDeckIds.has(card.deckId)) continue;
    const sched = card.scheduling;
    if (sched.filteredDeckId !== input.filteredDeck.id) continue;
    totalCardsInFilteredDeck += 1;
    if (sched.suspended || isCardBuried(sched, currentStudyDay)) continue;
    eligible.push(card);
  }

  const intradayDue: SchedulerCardInput[] = [];
  const mainPool: SchedulerCardInput[] = [];
  const learnAhead: SchedulerCardInput[] = [];
  const waiting: SchedulerCardInput[] = [];

  if (input.filteredDeck.reschedule) {
    for (const card of eligible) {
      const sched = card.scheduling;
      if (isIntradayLearningCard(sched) && sched.dueAt !== null) {
        if (sched.dueAt <= input.now) {
          intradayDue.push(card);
        } else if (sched.dueAt <= learnAheadCutoff || input.includeWaitingLearning === true) {
          learnAhead.push(card);
        } else {
          waiting.push(card);
        }
      } else {
        mainPool.push(card);
      }
    }

    const compareByDueAt = (a: SchedulerCardInput, b: SchedulerCardInput) => {
      const diff = (a.scheduling.dueAt ?? 0) - (b.scheduling.dueAt ?? 0);
      return diff !== 0 ? diff : compareByFilteredOrder(a, b);
    };
    intradayDue.sort(compareByDueAt);
    mainPool.sort(compareByFilteredOrder);
    learnAhead.sort(compareByDueAt);
    waiting.sort(compareByDueAt);
  } else {
    // Cram mode: due `filteredCramDueAt` repeats first, then un-crammed cards by `filteredOrder`,
    // then future `filteredCramDueAt` repeats wait until due (or admitted if `includeWaitingLearning`).
    for (const card of eligible) {
      const cramDueAt = card.scheduling.filteredCramDueAt;
      if (cramDueAt !== null) {
        if (cramDueAt <= input.now) {
          intradayDue.push(card);
        } else if (input.includeWaitingLearning === true) {
          learnAhead.push(card);
        } else {
          waiting.push(card);
        }
      } else {
        mainPool.push(card);
      }
    }

    const compareByCramDueAt = (a: SchedulerCardInput, b: SchedulerCardInput) => {
      const diff = (a.scheduling.filteredCramDueAt ?? 0) - (b.scheduling.filteredCramDueAt ?? 0);
      return diff !== 0 ? diff : compareByFilteredOrder(a, b);
    };
    intradayDue.sort(compareByCramDueAt);
    mainPool.sort(compareByFilteredOrder);
    learnAhead.sort(compareByCramDueAt);
    waiting.sort(compareByCramDueAt);
  }

  const items: StudyQueueItem[] = [
    ...intradayDue.map((card) => ({
      cardId: card.id,
      homeDeckId: card.deckId,
      bucket: "intraday_due" as const,
    })),
    ...mainPool.map((card) => ({
      cardId: card.id,
      homeDeckId: card.deckId,
      bucket:
        card.scheduling.state === "new"
          ? ("new" as const)
          : card.scheduling.state === "review"
            ? ("review" as const)
            : ("interday_learn" as const),
    })),
    ...learnAhead.map((card) => ({
      cardId: card.id,
      homeDeckId: card.deckId,
      bucket: "learn_ahead" as const,
    })),
  ];

  let newCount = 0;
  let learnCount = 0;
  let dueCount = 0;
  for (const card of [...intradayDue, ...mainPool, ...learnAhead]) {
    if (!input.filteredDeck.reschedule && card.scheduling.filteredCramDueAt !== null) {
      learnCount += 1;
    } else if (card.scheduling.state === "new") {
      newCount += 1;
    } else if (card.scheduling.state === "review") {
      dueCount += 1;
    } else {
      learnCount += 1;
    }
  }

  const nextWaitingDueAt = input.filteredDeck.reschedule
    ? (waiting[0]?.scheduling.dueAt ?? null)
    : (waiting[0]?.scheduling.filteredCramDueAt ?? null);

  return {
    filteredDeckId: input.filteredDeck.id,
    studyDay: currentStudyDay,
    items,
    nextCardId: items[0]?.cardId ?? null,
    counts: {
      newCount,
      learnCount,
      dueCount,
      totalDue: items.length,
    },
    totalCardsInFilteredDeck,
    nextWaitingLearningDueAt: nextWaitingDueAt,
    waitingLearningCardIds: waiting.map((c) => c.id),
  };
}

export interface FilteredDeckRatingPreview {
  readonly rating: ReviewRating;
  readonly nextScheduling: SchedulingState;
  readonly reviewKind: "learn" | "review" | "relearn" | "cram";
  readonly intervalKind: "intraday" | "interday" | "exit";
  readonly delayMs: number | null;
  readonly intervalDays: number | null;
  readonly elapsedDays: number | null;
}

export type FilteredDeckRatingPreviewMap = Readonly<
  Record<ReviewRating, FilteredDeckRatingPreview>
>;

export interface PreviewFilteredDeckRatingsInput {
  readonly filteredDeck: Pick<FilteredDeck, "id" | "reschedule" | "cramDelays">;
  readonly card: { readonly id: string; readonly scheduling: SchedulingState };
  readonly context: ScheduleContext;
}

function applyRescheduleReturnRule(
  nextScheduling: SchedulingState,
  filteredDeckId: string,
  filteredOrder: number | null,
): SchedulingState {
  // Keep Card inside the Filtered Deck only while completing intraday learning/relearning steps
  // (and not suspended as a Leech). Graduating to `review` or crossing into interday `DayLearn`
  // returns the Card losslessly to its Home Deck.
  if (isIntradayLearningCard(nextScheduling) && !nextScheduling.suspended) {
    return {
      ...nextScheduling,
      filteredDeckId,
      filteredOrder,
      filteredCramDueAt: null,
    };
  }
  return {
    ...nextScheduling,
    filteredDeckId: null,
    filteredOrder: null,
    filteredCramDueAt: null,
  };
}

/**
 * Computes deterministic rating previews for a Card studied inside a Filtered Deck
 * (`Reschedule` using Home Deck preset, or `Cram` with configurable Again/Hard/Good delays
 * and `Easy` -> Exit).
 */
export function previewFilteredDeckRatings(
  input: PreviewFilteredDeckRatingsInput,
): FilteredDeckRatingPreviewMap {
  const { filteredDeck, card, context } = input;

  if (filteredDeck.reschedule) {
    const homePreviews = previewRatings(card, context);
    const out = {} as Record<ReviewRating, FilteredDeckRatingPreview>;
    for (const rating of RATINGS) {
      const p = homePreviews[rating];
      out[rating] = {
        rating,
        nextScheduling: applyRescheduleReturnRule(
          p.nextScheduling,
          filteredDeck.id,
          card.scheduling.filteredOrder,
        ),
        reviewKind: p.reviewKind,
        intervalKind: p.intervalKind,
        delayMs: p.delayMs,
        intervalDays: p.intervalDays,
        elapsedDays: p.elapsedDays,
      };
    }
    return out;
  }

  // Cram / Preview mode: never mutates FSRS (S, D), dueAt/dueDay, reps, lapses, or burial.
  const delayByRating: Readonly<Record<1 | 2 | 3, number>> = {
    1: Math.max(1_000, Math.round(filteredDeck.cramDelays.againMinutes * MS_PER_MINUTE)),
    2: Math.max(1_000, Math.round(filteredDeck.cramDelays.hardMinutes * MS_PER_MINUTE)),
    3: Math.max(1_000, Math.round(filteredDeck.cramDelays.goodMinutes * MS_PER_MINUTE)),
  };

  const makeCramRepeat = (rating: 1 | 2 | 3): FilteredDeckRatingPreview => {
    const delayMs = delayByRating[rating];
    return {
      rating,
      nextScheduling: {
        ...card.scheduling,
        filteredDeckId: filteredDeck.id,
        filteredCramDueAt: context.now + delayMs,
      },
      reviewKind: "cram",
      intervalKind: "intraday",
      delayMs,
      intervalDays: null,
      elapsedDays: null,
    };
  };

  return {
    1: makeCramRepeat(1),
    2: makeCramRepeat(2),
    3: makeCramRepeat(3),
    4: {
      rating: 4,
      nextScheduling: {
        ...card.scheduling,
        filteredDeckId: null,
        filteredOrder: null,
        filteredCramDueAt: null,
      },
      reviewKind: "cram",
      intervalKind: "exit",
      delayMs: null,
      intervalDays: null,
      elapsedDays: null,
    },
  };
}

export interface ScheduleFilteredDeckReviewInput {
  readonly filteredDeck: Pick<FilteredDeck, "id" | "reschedule" | "cramDelays">;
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

export interface ScheduleFilteredDeckReviewResult {
  readonly rating: ReviewRating;
  readonly reviewedAt: number;
  readonly studyDay: StudyDay;
  readonly kind: "learn" | "review" | "relearn" | "cram";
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

/**
 * Commits a single Card rating inside a Filtered Deck (`Reschedule` or `Cram` mode).
 */
export function scheduleFilteredDeckReview(
  input: ScheduleFilteredDeckReviewInput,
): ScheduleFilteredDeckReviewResult {
  const { filteredDeck, card, rating, durationMs, context, siblings, noteTags } = input;

  if (filteredDeck.reschedule) {
    const res = scheduleReview({
      card,
      rating,
      durationMs,
      context,
      siblings,
      noteTags,
    });
    return {
      ...res,
      nextScheduling: applyRescheduleReturnRule(
        res.nextScheduling,
        filteredDeck.id,
        card.scheduling.filteredOrder,
      ),
    };
  }

  const currentStudyDay = getStudyDay(context.now, context.studyDayContext);
  const preview = previewFilteredDeckRatings({ filteredDeck, card, context })[rating];
  const cappedDurationMs = capReviewDurationMs(durationMs, context.preset.maxAnswerSeconds);

  return {
    rating,
    reviewedAt: context.now,
    studyDay: currentStudyDay,
    kind: "cram",
    durationMs: cappedDurationMs,
    cardStateBefore: card.scheduling.state,
    scheduledDaysBefore: card.scheduling.scheduledDays,
    elapsedDays: null,
    stateBefore: {
      scheduling: { ...card.scheduling },
      buriedSiblingIds: [],
      addedLeechTag: false,
    },
    nextScheduling: preview.nextScheduling,
    buriedSiblingIds: [],
    buriedUntilDay: null,
    leechTriggered: false,
    leechActionApplied: null,
    addedLeechTag: false,
  };
}
