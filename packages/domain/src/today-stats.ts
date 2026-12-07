import type { CardQueueState, ReviewRating, StudyDay } from "./models";

/** M6 Today Summary counters for eligible Reviews on one Study Day. */
export interface TodayStatsCounters {
  readonly countsByKind: Readonly<Record<"learn" | "review" | "relearn" | "cram", number>>;
  readonly durationMs: number;
  readonly againCount: number;
  readonly scheduledCount: number;
  readonly scheduledPassCount: number;
  readonly newCardsCount: number;
}

export interface TodaySummary extends TodayStatsCounters {
  readonly totalCount: number;
  readonly averageDurationMs: number | null;
}

export interface TodayStatsBaseline {
  readonly currentStudyDay: StudyDay;
  readonly collection: TodayStatsCounters;
  /** Direct Home Deck counters only. Decks without eligible Reviews today are omitted. */
  readonly byHomeDeck: Readonly<Record<string, TodayStatsCounters>>;
  /**
   * Counters of each active Card reviewed today. Bounded by today's reviewed Cards; lets a replica
   * attribute them to the Card's local Home Deck after a Trash or move on this device. Absent on
   * older replicas, which fall back to `byHomeDeck`.
   */
  readonly byCard?: Readonly<Record<string, TodayStatsCounters>>;
  /**
   * Active Cards counted as New Cards today, with their count of scheduled new-state Reviews.
   * Bounded by today's New Cards; lets a replica keep New Cards distinct across local Reviews and Undo.
   */
  readonly newCardReviewCounts: Readonly<Record<string, number>>;
  readonly streakBeforeToday: number;
  readonly studiedYesterday: boolean;
}

type TodayReviewKind = keyof TodayStatsCounters["countsByKind"];

const scheduledKinds = {
  learn: true,
  review: true,
  relearn: true,
  cram: false,
} as const satisfies Record<TodayReviewKind, boolean>;

/** The M6 Today Summary inputs of one eligible Review. */
export interface TodayReviewActivity {
  readonly cardId: string;
  readonly studyDay: StudyDay;
  readonly kind: TodayReviewKind;
  readonly rating: ReviewRating | null;
  /** Already capped by the scheduler when the Review was made. */
  readonly durationMs: number;
  readonly cardStateBefore: CardQueueState | null;
}

/** This device's Reviews relative to the replica's Today Stats baseline. */
export interface LocalTodayActivity {
  /** Eligible Reviews that the baseline does not contain yet. */
  readonly added: readonly TodayReviewActivity[];
  /** Reviews the baseline contains that this device has undone. */
  readonly undone: readonly TodayReviewActivity[];
}

export interface TodaySummaryProjection {
  readonly baseline: TodayStatsBaseline | undefined;
  readonly studyDay: StudyDay;
  readonly activity: LocalTodayActivity;
  /** Home Deck of each active Card in the local view. */
  readonly activeCardDecks: ReadonlyMap<string, string>;
  /** Active Decks of a Deck subtree; Collection scope when omitted. */
  readonly deckIds?: ReadonlySet<string>;
}

/** Baseline counters of a Deck subtree, by each Card's local Home Deck when the baseline has them. */
function deckCounters(
  baseline: TodayStatsBaseline,
  deckIds: ReadonlySet<string>,
  activeCardDecks: ReadonlyMap<string, string>,
): (TodayStatsCounters | undefined)[] {
  if (!baseline.byCard) return [...deckIds].map((id) => baseline.byHomeDeck[id]);
  return Object.entries(baseline.byCard).map(([cardId, counters]) => {
    const deckId = activeCardDecks.get(cardId);
    return deckId !== undefined && deckIds.has(deckId) ? counters : undefined;
  });
}

/**
 * Today Summary for a replica: the baseline from its canonical checkpoint plus local activity.
 * Collection totals keep detached and trashed history from the baseline; Deck totals count only
 * active Cards in the subtree. A baseline from an earlier Study Day contributes nothing.
 */
export function projectTodaySummary({
  baseline,
  studyDay,
  activity,
  activeCardDecks,
  deckIds,
}: TodaySummaryProjection): TodaySummary {
  const current = baseline?.currentStudyDay === studyDay ? baseline : undefined;
  const countsByKind = { learn: 0, review: 0, relearn: 0, cram: 0 };
  const totals = {
    durationMs: 0,
    againCount: 0,
    scheduledCount: 0,
    scheduledPassCount: 0,
    newCardsCount: 0,
  };
  const counted = current
    ? deckIds
      ? deckCounters(current, deckIds, activeCardDecks)
      : [current.collection]
    : [];
  for (const counters of counted) {
    if (!counters) continue;
    for (const kind of Object.keys(countsByKind) as TodayReviewKind[]) {
      countsByKind[kind] += counters.countsByKind[kind];
    }
    totals.durationMs += counters.durationMs;
    totals.againCount += counters.againCount;
    totals.scheduledCount += counters.scheduledCount;
    totals.scheduledPassCount += counters.scheduledPassCount;
    totals.newCardsCount += counters.newCardsCount;
  }

  const newCardReviews = new Map(Object.entries(current?.newCardReviewCounts ?? {}));
  function apply(review: TodayReviewActivity, sign: 1 | -1) {
    // An undone Review can only leave the baseline that contains it.
    if (review.studyDay !== studyDay || (sign < 0 && !current)) return;
    const deckId = activeCardDecks.get(review.cardId);
    const inScope = !deckIds || (deckId !== undefined && deckIds.has(deckId));
    const scheduled = scheduledKinds[review.kind];
    if (inScope) {
      countsByKind[review.kind] += sign;
      totals.durationMs += sign * review.durationMs;
      if (scheduled) {
        totals.scheduledCount += sign;
        if (review.rating === 1) totals.againCount += sign;
        else if (review.rating !== null) totals.scheduledPassCount += sign;
      }
    }
    if (!scheduled || review.cardStateBefore !== "new") return;
    // New Cards are distinct Cards: only the first counted Review adds one, the last removes it.
    const previous = newCardReviews.get(review.cardId) ?? 0;
    const next = Math.max(0, previous + sign);
    newCardReviews.set(review.cardId, next);
    if (inScope && (previous === 0) !== (next === 0)) totals.newCardsCount += sign;
  }
  for (const review of activity.undone) apply(review, -1);
  for (const review of activity.added) apply(review, 1);

  const totalCount =
    countsByKind.learn + countsByKind.review + countsByKind.relearn + countsByKind.cram;
  return {
    ...totals,
    countsByKind,
    totalCount,
    averageDurationMs: totalCount > 0 ? totals.durationMs / totalCount : null,
  };
}
