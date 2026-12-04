import {
  type CardQueueState,
  DEFAULT_DAY_ROLLOVER_HOUR,
  DEFAULT_DECK_PRESET_CONFIG,
  DEFAULT_TIMEZONE,
  type Deck,
  type DeckPresetConfig,
  getDeckAncestorIds,
  type ReviewKind,
  type SchedulingState,
  type StudyDay,
} from "@openstudy/domain";

export interface DeckCountCardInput {
  readonly id: string;
  readonly deckId: string;
  readonly trashedAt: number | null;
  readonly scheduling: SchedulingState;
}

export interface DeckCountReviewInput {
  readonly deckId: string | null;
  readonly kind: ReviewKind;
  readonly cardStateBefore: CardQueueState | null;
  readonly undoneAt: number | null;
  readonly isInterdayLearn?: boolean;
}

export interface DeckRollupCounts {
  readonly newCount: number;
  readonly learnCount: number;
  readonly dueCount: number;
  readonly totalCards: number;
}

export interface ComputeDeckTreeCountsInput {
  readonly studyDay: StudyDay;
  readonly decks: readonly Deck[];
  readonly presetsById: ReadonlyMap<string, DeckPresetConfig>;
  readonly cards: readonly DeckCountCardInput[];
  readonly reviewsToday: readonly DeckCountReviewInput[];
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function formatCalendarDate(year: number, month: number, day: number): StudyDay {
  return `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(day)}`;
}

function subtractOneCalendarDay(year: number, month: number, day: number): StudyDay {
  const utc = new Date(Date.UTC(year, month - 1, day));
  utc.setUTCDate(utc.getUTCDate() - 1);
  return formatCalendarDate(utc.getUTCFullYear(), utc.getUTCMonth() + 1, utc.getUTCDate());
}

/**
 * Computes the canonical `YYYY-MM-DD` Study Day for `(nowMs, timezone, dayRolloverHour)`
 * using local calendar date arithmetic so DST spring-forward/fall-back transitions never drift.
 */
export function computeStudyDay(
  nowMs: number,
  timezone: string = DEFAULT_TIMEZONE,
  dayRolloverHour: number = DEFAULT_DAY_ROLLOVER_HOUR,
): StudyDay {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: DEFAULT_TIMEZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
    });
  }

  const parts = formatter.formatToParts(new Date(nowMs));
  const year = Number(parts.find((part) => part.type === "year")?.value ?? "1970");
  const month = Number(parts.find((part) => part.type === "month")?.value ?? "01");
  const day = Number(parts.find((part) => part.type === "day")?.value ?? "01");
  const rawHour = Number(parts.find((part) => part.type === "hour")?.value ?? "0");
  const hour = rawHour === 24 ? 0 : rawHour;

  if (hour < dayRolloverHour) {
    return subtractOneCalendarDay(year, month, day);
  }
  return formatCalendarDate(year, month, day);
}

interface RawDeckBucket {
  totalCards: number;
  newCards: number;
  intradayLearn: number;
  interdayLearn: number;
  dueReviews: number;
}

interface EffectiveDeckLimit {
  readonly remainingNew: number;
  readonly remainingReviews: number;
  readonly newCardsIgnoreReviewLimit: boolean;
}

interface BottomUpSubtree {
  readonly totalCards: number;
  readonly intradayLearn: number;
  readonly availInterdayLearn: number;
  readonly availReview: number;
  readonly availNew: number;
}

function resolveEffectiveDeckLimits(
  deck: Deck,
  preset: DeckPresetConfig,
  studyDay: StudyDay,
  newDoneToday: number,
  reviewsDoneToday: number,
): EffectiveDeckLimit {
  let newPerDay = preset.newPerDay;
  let reviewsPerDay = preset.reviewsPerDay;

  const dailyOverride = deck.overrides?.dailyLimits;
  if (dailyOverride) {
    const overrideApplies =
      dailyOverride.studyDay === undefined ||
      dailyOverride.studyDay === null ||
      dailyOverride.studyDay === studyDay;
    if (overrideApplies) {
      if (typeof dailyOverride.newPerDay === "number" && dailyOverride.newPerDay >= 0) {
        newPerDay = dailyOverride.newPerDay;
      }
      if (typeof dailyOverride.reviewsPerDay === "number" && dailyOverride.reviewsPerDay >= 0) {
        reviewsPerDay = dailyOverride.reviewsPerDay;
      }
    }
  }

  return {
    remainingNew: Math.max(0, newPerDay - newDoneToday),
    remainingReviews: Math.max(0, reviewsPerDay - reviewsDoneToday),
    newCardsIgnoreReviewLimit: preset.newCardsIgnoreReviewLimit,
  };
}

function isCardBuriedOnStudyDay(scheduling: SchedulingState, studyDay: StudyDay): boolean {
  return scheduling.buriedUntilDay !== null && scheduling.buriedUntilDay >= studyDay;
}

/**
 * Computes rolled-up `New` / `Learn` / `Due` counts for every active Deck in a Collection
 * following Anki v3 "Limits Start From Top" semantics regardless of UI expand/collapse state.
 *
 * Pure helper over `@openstudy/domain` types so `@openstudy/scheduler` (#37/#40) can share
 * or replace the rollup seam cleanly.
 */
export function computeDeckTreeCounts(
  input: ComputeDeckTreeCountsInput,
): Map<string, DeckRollupCounts> {
  const { studyDay, presetsById, cards, reviewsToday } = input;
  const activeDecks = input.decks.filter((deck) => deck.trashedAt === null);
  const decksById = new Map<string, Deck>(activeDecks.map((deck) => [deck.id, deck]));

  const childrenByParent = new Map<string | null, Deck[]>();
  for (const deck of activeDecks) {
    const effectiveParentId =
      deck.parentDeckId !== null && decksById.has(deck.parentDeckId) ? deck.parentDeckId : null;
    const list = childrenByParent.get(effectiveParentId);
    if (list) {
      list.push(deck);
    } else {
      childrenByParent.set(effectiveParentId, [deck]);
    }
  }

  // 1. Bucket own Cards per active Deck
  const rawByDeckId = new Map<string, RawDeckBucket>();
  for (const deck of activeDecks) {
    rawByDeckId.set(deck.id, {
      totalCards: 0,
      newCards: 0,
      intradayLearn: 0,
      interdayLearn: 0,
      dueReviews: 0,
    });
  }

  for (const card of cards) {
    if (card.trashedAt !== null) {
      continue;
    }
    const bucket = rawByDeckId.get(card.deckId);
    if (!bucket) {
      continue;
    }
    bucket.totalCards += 1;

    const sched = card.scheduling;
    if (
      sched.suspended ||
      sched.filteredDeckId !== null ||
      isCardBuriedOnStudyDay(sched, studyDay)
    ) {
      continue;
    }

    if (sched.state === "new") {
      bucket.newCards += 1;
    } else if (sched.state === "learning" || sched.state === "relearning") {
      if (sched.dueDay === null) {
        bucket.intradayLearn += 1;
      } else if (sched.dueDay <= studyDay) {
        bucket.interdayLearn += 1;
      }
    } else if (sched.state === "review") {
      if (sched.dueDay !== null && sched.dueDay <= studyDay) {
        bucket.dueReviews += 1;
      }
    }
  }

  // 2. Roll up today's non-undone reviews across Home Deck + all ancestor Decks
  const newDoneByDeckId = new Map<string, number>();
  const reviewsDoneByDeckId = new Map<string, number>();

  for (const review of reviewsToday) {
    if (review.undoneAt !== null || review.deckId === null || !decksById.has(review.deckId)) {
      continue;
    }
    const isNewIntro = review.kind === "learn" && review.cardStateBefore === "new";
    const isReviewCounted = review.kind === "review" || review.isInterdayLearn === true;
    if (!isNewIntro && !isReviewCounted) {
      continue;
    }

    const affectedIds = [review.deckId, ...getDeckAncestorIds(review.deckId, decksById)];
    for (const id of affectedIds) {
      if (isNewIntro) {
        newDoneByDeckId.set(id, (newDoneByDeckId.get(id) ?? 0) + 1);
      }
      if (isReviewCounted) {
        reviewsDoneByDeckId.set(id, (reviewsDoneByDeckId.get(id) ?? 0) + 1);
      }
    }
  }

  // 3. Resolve effective daily remaining limits per Deck
  const limitsByDeckId = new Map<string, EffectiveDeckLimit>();
  for (const deck of activeDecks) {
    const preset = presetsById.get(deck.presetId) ?? DEFAULT_DECK_PRESET_CONFIG;
    limitsByDeckId.set(
      deck.id,
      resolveEffectiveDeckLimits(
        deck,
        preset,
        studyDay,
        newDoneByDeckId.get(deck.id) ?? 0,
        reviewsDoneByDeckId.get(deck.id) ?? 0,
      ),
    );
  }

  // 4. Bottom-up pass: compute each Deck's own-limit-bounded subtree availability
  const bottomUpByDeckId = new Map<string, BottomUpSubtree>();

  function computeBottomUp(deckId: string): BottomUpSubtree {
    const existing = bottomUpByDeckId.get(deckId);
    if (existing) {
      return existing;
    }

    const bucket = rawByDeckId.get(deckId) ?? {
      totalCards: 0,
      newCards: 0,
      intradayLearn: 0,
      interdayLearn: 0,
      dueReviews: 0,
    };
    const limit = limitsByDeckId.get(deckId) ?? {
      remainingNew: DEFAULT_DECK_PRESET_CONFIG.newPerDay,
      remainingReviews: DEFAULT_DECK_PRESET_CONFIG.reviewsPerDay,
      newCardsIgnoreReviewLimit: DEFAULT_DECK_PRESET_CONFIG.newCardsIgnoreReviewLimit,
    };

    let totalCards = bucket.totalCards;
    let intradayLearn = bucket.intradayLearn;
    let sumInterdayLearn = bucket.interdayLearn;
    let sumReview = bucket.dueReviews;
    let sumNew = bucket.newCards;

    for (const child of childrenByParent.get(deckId) ?? []) {
      const childSub = computeBottomUp(child.id);
      totalCards += childSub.totalCards;
      intradayLearn += childSub.intradayLearn;
      sumInterdayLearn += childSub.availInterdayLearn;
      sumReview += childSub.availReview;
      sumNew += childSub.availNew;
    }

    const availInterdayLearn = Math.min(limit.remainingReviews, sumInterdayLearn);
    const reviewSlotsAfterInterday = Math.max(0, limit.remainingReviews - availInterdayLearn);
    const availReview = Math.min(reviewSlotsAfterInterday, sumReview);

    const newCap = limit.newCardsIgnoreReviewLimit
      ? limit.remainingNew
      : Math.min(
          limit.remainingNew,
          Math.max(0, limit.remainingReviews - availInterdayLearn - availReview),
        );
    const availNew = Math.min(newCap, sumNew);

    const result: BottomUpSubtree = {
      totalCards,
      intradayLearn,
      availInterdayLearn,
      availReview,
      availNew,
    };
    bottomUpByDeckId.set(deckId, result);
    return result;
  }

  for (const rootDeck of childrenByParent.get(null) ?? []) {
    computeBottomUp(rootDeck.id);
  }

  // 5. Top-down pass ("Limits Start From Top"): clamp every Deck by ancestor remaining limits
  const result = new Map<string, DeckRollupCounts>();

  function computeTopDown(
    deckId: string,
    ancestorReviewCap: number,
    ancestorNewCap: number,
    ancestorEnforcesReviewLimitOnNew: boolean,
  ): void {
    const sub = bottomUpByDeckId.get(deckId);
    const limit = limitsByDeckId.get(deckId);
    if (!sub || !limit) {
      return;
    }

    const effectiveReviewCap = Math.min(ancestorReviewCap, limit.remainingReviews);
    const effectiveNewCap = Math.min(ancestorNewCap, limit.remainingNew);
    const enforcesReviewLimitOnNew =
      ancestorEnforcesReviewLimitOnNew || !limit.newCardsIgnoreReviewLimit;

    const cappedInterdayLearn = Math.min(sub.availInterdayLearn, effectiveReviewCap);
    const remainingReviewAfterInterday = Math.max(0, effectiveReviewCap - cappedInterdayLearn);
    const dueCount = Math.min(sub.availReview, remainingReviewAfterInterday);
    const learnCount = sub.intradayLearn + cappedInterdayLearn;

    const finalNewCap = enforcesReviewLimitOnNew
      ? Math.min(effectiveNewCap, Math.max(0, effectiveReviewCap - cappedInterdayLearn - dueCount))
      : effectiveNewCap;
    const newCount = Math.min(sub.availNew, finalNewCap);

    result.set(deckId, {
      newCount,
      learnCount,
      dueCount,
      totalCards: sub.totalCards,
    });

    for (const child of childrenByParent.get(deckId) ?? []) {
      computeTopDown(child.id, effectiveReviewCap, effectiveNewCap, enforcesReviewLimitOnNew);
    }
  }

  for (const rootDeck of childrenByParent.get(null) ?? []) {
    computeTopDown(rootDeck.id, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, false);
  }

  return result;
}
