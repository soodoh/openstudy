import {
  type Card,
  getDeckAncestorIds,
  type NewCardMix,
  type Review,
  type StudyDay,
} from "@openstudy/domain";
import { isCardBuried, isInterdayLearningCard, isIntradayLearningCard } from "./effects";
import { computeRetrievability } from "./fsrs";
import { deterministicUnitFloat } from "./fuzz";
import {
  type EffectiveDeckConfig,
  resolveEffectiveDeckConfig,
  type SchedulerDeckInput,
  type SchedulerPresetInput,
} from "./presets";
import { compareStudyDays, getStudyDay, type StudyDayContext } from "./study-day";

const MS_PER_MINUTE = 60_000;

export type SchedulerCardInput = Pick<
  Card,
  "id" | "noteId" | "deckId" | "scheduling" | "trashedAt"
>;

export interface DeckDailyUsage {
  /** New Cards introduced today whose Home Deck is this exact Deck. */
  readonly newCount: number;
  /** Review and interday DayLearn Cards studied today whose Home Deck is this exact Deck. */
  readonly reviewCount: number;
}

export interface DeckStudyCounts {
  readonly newCount: number;
  readonly learnCount: number;
  readonly dueCount: number;
  readonly totalDue: number;
}

export type StudyQueueBucket = "intraday_due" | "interday_learn" | "review" | "new" | "learn_ahead";

export interface StudyQueueItem {
  readonly cardId: string;
  readonly homeDeckId: string;
  readonly bucket: StudyQueueBucket;
}

export interface StudyQueueResult {
  readonly targetDeckId: string;
  readonly studyDay: StudyDay;
  readonly items: readonly StudyQueueItem[];
  readonly nextCardId: string | null;
  readonly counts: DeckStudyCounts;
  /** Earliest `dueAt` among intraday learning/relearning Cards outside `learnAheadMinutes`, if any. */
  readonly nextWaitingLearningDueAt: number | null;
  readonly waitingLearningCardIds: readonly string[];
}

export interface ComputeDeckSubtreeCountsInput {
  readonly decks: readonly SchedulerDeckInput[];
  readonly presets: readonly SchedulerPresetInput[];
  readonly cards: readonly SchedulerCardInput[];
  readonly now: number;
  readonly studyDayContext: StudyDayContext;
  readonly dailyUsageByDeckId?: ReadonlyMap<string, DeckDailyUsage>;
}

export interface BuildStudyQueueInput extends ComputeDeckSubtreeCountsInput {
  readonly targetDeckId: string;
  /**
   * When true, admits out-of-window intraday learning/relearning cards into the `learn_ahead`
   * bucket ("Study learning cards early") instead of holding them in `waitingLearningCardIds`.
   */
  readonly includeWaitingLearning?: boolean;
}

export type DailyUsageReviewInput = Pick<
  Review,
  "cardId" | "studyDay" | "kind" | "cardStateBefore" | "undoneAt" | "stateBefore"
> &
  Partial<Pick<Review, "scheduledDaysBefore">>;

export function isImportedInterdayLearningReview(
  review: Pick<Review, "cardStateBefore"> & Partial<Pick<Review, "scheduledDaysBefore">>,
): boolean {
  return (
    (review.cardStateBefore === "learning" || review.cardStateBefore === "relearning") &&
    (review.scheduledDaysBefore ?? 0) >= 1
  );
}

/** Count introductions, Reviews, and interday learning against daily limits per Card. */
export function summarizeDailyUsageByCard(
  reviews: readonly DailyUsageReviewInput[],
  currentStudyDay: StudyDay,
): Map<string, DeckDailyUsage> {
  const counts = new Map<string, { newCount: number; reviewCount: number }>();
  for (const rev of reviews) {
    if (rev.undoneAt !== null || rev.studyDay !== currentStudyDay || rev.cardId === null) continue;
    if (rev.kind === "cram" || rev.kind === "manual" || rev.kind === "rescheduled") continue;
    const entry = counts.get(rev.cardId) ?? { newCount: 0, reviewCount: 0 };
    if (rev.cardStateBefore === "new") {
      entry.newCount += 1;
    } else if (
      rev.cardStateBefore === "review" ||
      (rev.stateBefore
        ? isInterdayLearningCard(rev.stateBefore.scheduling)
        : isImportedInterdayLearningReview(rev))
    ) {
      entry.reviewCount += 1;
    }
    counts.set(rev.cardId, entry);
  }
  return counts;
}

/** Roll today's usage up to the current Home Deck of each active Card. */
export function summarizeDailyUsageByHomeDeck(
  countsByCard: ReadonlyMap<string, DeckDailyUsage>,
  cardsById: ReadonlyMap<string, Pick<Card, "id" | "deckId">>,
): Map<string, DeckDailyUsage> {
  const counts = new Map<string, { newCount: number; reviewCount: number }>();
  for (const [cardId, usage] of countsByCard) {
    const card = cardsById.get(cardId);
    if (!card) continue;
    const entry = counts.get(card.deckId) ?? { newCount: 0, reviewCount: 0 };
    entry.newCount += usage.newCount;
    entry.reviewCount += usage.reviewCount;
    counts.set(card.deckId, entry);
  }
  return counts;
}

export function summarizeDailyUsageFromReviews(
  reviews: readonly DailyUsageReviewInput[],
  cardsById: ReadonlyMap<string, Pick<Card, "id" | "deckId">>,
  currentStudyDay: StudyDay,
): Map<string, DeckDailyUsage> {
  return summarizeDailyUsageByHomeDeck(
    summarizeDailyUsageByCard(reviews, currentStudyDay),
    cardsById,
  );
}

interface HierarchyContext {
  readonly currentStudyDay: StudyDay;
  readonly activeDecksById: Map<string, SchedulerDeckInput>;
  readonly childrenByParentId: Map<string | null, string[]>;
  readonly presetsById: Map<string, SchedulerPresetInput>;
  readonly effectiveByDeckId: Map<string, EffectiveDeckConfig>;
  readonly ownRemainingByDeckId: Map<
    string,
    { readonly newRemaining: number; readonly reviewRemaining: number }
  >;
  readonly ancestorChainByDeckId: Map<string, readonly string[]>;
}

function buildHierarchyContext(input: ComputeDeckSubtreeCountsInput): HierarchyContext {
  const currentStudyDay = getStudyDay(input.now, input.studyDayContext);
  const allDecksById = new Map(input.decks.map((d) => [d.id, d]));
  const presetsById = new Map(input.presets.map((p) => [p.id, p]));

  // Exclude any Deck that is trashed or has a trashed ancestor.
  const activeDecksById = new Map<string, SchedulerDeckInput>();
  for (const deck of input.decks) {
    if (deck.trashedAt !== null) {
      continue;
    }
    const ancestors = getDeckAncestorIds(deck.id, allDecksById);
    const hasTrashedAncestor = ancestors.some((ancestorId) => {
      const ancestor = allDecksById.get(ancestorId);
      return !ancestor || ancestor.trashedAt !== null;
    });
    if (!hasTrashedAncestor) {
      activeDecksById.set(deck.id, deck);
    }
  }

  const childrenByParentId = new Map<string | null, string[]>();
  const ancestorChainByDeckId = new Map<string, readonly string[]>();

  for (const deck of activeDecksById.values()) {
    const parentId =
      deck.parentDeckId !== null && activeDecksById.has(deck.parentDeckId)
        ? deck.parentDeckId
        : null;
    const list = childrenByParentId.get(parentId);
    if (list) {
      list.push(deck.id);
    } else {
      childrenByParentId.set(parentId, [deck.id]);
    }
    const ancestors = getDeckAncestorIds(deck.id, activeDecksById);
    ancestorChainByDeckId.set(deck.id, [...ancestors, deck.id]);
  }

  const effectiveByDeckId = new Map<string, EffectiveDeckConfig>();
  for (const deckId of activeDecksById.keys()) {
    effectiveByDeckId.set(
      deckId,
      resolveEffectiveDeckConfig(deckId, activeDecksById, presetsById, currentStudyDay),
    );
  }

  // Roll up daily usage from every Deck to all of its ancestors.
  const subtreeUsageByDeckId = new Map<string, { newCount: number; reviewCount: number }>();
  for (const deckId of activeDecksById.keys()) {
    subtreeUsageByDeckId.set(deckId, { newCount: 0, reviewCount: 0 });
  }
  if (input.dailyUsageByDeckId) {
    for (const [deckId, usage] of input.dailyUsageByDeckId.entries()) {
      const chain = ancestorChainByDeckId.get(deckId);
      if (!chain) {
        continue;
      }
      for (const ancestorId of chain) {
        const totals = subtreeUsageByDeckId.get(ancestorId);
        if (totals) {
          totals.newCount += usage.newCount;
          totals.reviewCount += usage.reviewCount;
        }
      }
    }
  }

  const ownRemainingByDeckId = new Map<
    string,
    { readonly newRemaining: number; readonly reviewRemaining: number }
  >();
  for (const deckId of activeDecksById.keys()) {
    const effective = effectiveByDeckId.get(deckId);
    if (!effective) {
      continue;
    }
    const used = subtreeUsageByDeckId.get(deckId) ?? { newCount: 0, reviewCount: 0 };
    const reviewRemaining = Math.max(0, effective.dailyLimits.reviewsPerDay - used.reviewCount);
    let newRemaining = Math.max(0, effective.dailyLimits.newPerDay - used.newCount);
    if (!effective.preset.newCardsIgnoreReviewLimit) {
      newRemaining = Math.min(newRemaining, reviewRemaining);
    }
    ownRemainingByDeckId.set(deckId, { newRemaining, reviewRemaining });
  }

  return {
    currentStudyDay,
    activeDecksById,
    childrenByParentId,
    presetsById,
    effectiveByDeckId,
    ownRemainingByDeckId,
    ancestorChainByDeckId,
  };
}

function isCardEligibleForHomeDeckStudy(
  card: SchedulerCardInput,
  currentStudyDay: StudyDay,
  activeDecksById: ReadonlyMap<string, SchedulerDeckInput>,
): boolean {
  if (card.trashedAt !== null) {
    return false;
  }
  if (!activeDecksById.has(card.deckId)) {
    return false;
  }
  const sched = card.scheduling;
  if (sched.suspended || sched.filteredDeckId !== null) {
    return false;
  }
  if (isCardBuried(sched, currentStudyDay)) {
    return false;
  }
  return true;
}

function collectSubtreeDeckIds(
  rootDeckId: string,
  childrenByParentId: ReadonlyMap<string | null, readonly string[]>,
): Set<string> {
  const result = new Set<string>([rootDeckId]);
  const stack = [rootDeckId];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) {
      break;
    }
    for (const childId of childrenByParentId.get(current) ?? []) {
      if (!result.has(childId)) {
        result.add(childId);
        stack.push(childId);
      }
    }
  }
  return result;
}

function deterministicSortKey(studyDay: StudyDay, cardId: string): number {
  return deterministicUnitFloat(`order:${studyDay}:${cardId}`);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function mixInterdayStreams(
  reviewStream: readonly StudyQueueItem[],
  newStream: readonly StudyQueueItem[],
  mixMode: NewCardMix,
): StudyQueueItem[] {
  if (newStream.length === 0) {
    return [...reviewStream];
  }
  if (reviewStream.length === 0) {
    return [...newStream];
  }
  if (mixMode === "before_reviews") {
    return [...newStream, ...reviewStream];
  }
  if (mixMode === "after_reviews") {
    return [...reviewStream, ...newStream];
  }

  // "mix": spread New cards evenly across the interday review stream deterministically.
  const result: StudyQueueItem[] = [];
  const totalReviews = reviewStream.length;
  const totalNew = newStream.length;
  const total = totalReviews + totalNew;
  let reviewIdx = 0;
  let newIdx = 0;

  for (let pos = 0; pos < total; pos += 1) {
    const desiredNewByNow = Math.floor(((pos + 1) * totalNew) / total);
    const nextNew = newStream[newIdx];
    const nextReview = reviewStream[reviewIdx];
    if (newIdx < desiredNewByNow && nextNew !== undefined) {
      result.push(nextNew);
      newIdx += 1;
    } else if (nextReview !== undefined) {
      result.push(nextReview);
      reviewIdx += 1;
    } else if (nextNew !== undefined) {
      result.push(nextNew);
      newIdx += 1;
    }
  }

  return result;
}

/**
 * Computes rolled-up `New` / `Learn` / `Due` counts for every active Deck in the hierarchy,
 * strictly enforcing Anki v3 "Limits Start From Top" across all ancestor Decks whether
 * the Deck tree is collapsed or expanded.
 */
export function computeDeckSubtreeCounts(
  input: ComputeDeckSubtreeCountsInput,
): Map<string, DeckStudyCounts> {
  const ctx = buildHierarchyContext(input);

  // Direct eligible raw counts per Deck (for non-intraday buckets) plus direct intraday dueAt timestamps
  const directNew = new Map<string, number>();
  const directDayLearn = new Map<string, number>();
  const directReview = new Map<string, number>();
  const directIntradayDueAts = new Map<string, number[]>();

  for (const deckId of ctx.activeDecksById.keys()) {
    directNew.set(deckId, 0);
    directDayLearn.set(deckId, 0);
    directReview.set(deckId, 0);
    directIntradayDueAts.set(deckId, []);
  }

  for (const card of input.cards) {
    if (!isCardEligibleForHomeDeckStudy(card, ctx.currentStudyDay, ctx.activeDecksById)) {
      continue;
    }
    const sched = card.scheduling;
    if (sched.state === "new") {
      directNew.set(card.deckId, (directNew.get(card.deckId) ?? 0) + 1);
    } else if (isIntradayLearningCard(sched) && sched.dueAt !== null) {
      directIntradayDueAts.get(card.deckId)?.push(sched.dueAt);
    } else if (isInterdayLearningCard(sched) && sched.dueDay !== null) {
      if (compareStudyDays(sched.dueDay, ctx.currentStudyDay) <= 0) {
        directDayLearn.set(card.deckId, (directDayLearn.get(card.deckId) ?? 0) + 1);
      }
    } else if (sched.state === "review") {
      if (sched.dueDay !== null && compareStudyDays(sched.dueDay, ctx.currentStudyDay) <= 0) {
        directReview.set(card.deckId, (directReview.get(card.deckId) ?? 0) + 1);
      }
    }
  }

  // Bottom-up aggregation capped by each Deck's own remaining limits
  const subtreeAvail = new Map<
    string,
    {
      readonly newAvail: number;
      readonly dayLearnAvail: number;
      readonly reviewAvail: number;
      readonly intradayDueAts: readonly number[];
    }
  >();

  function visitBottomUp(deckId: string): {
    readonly newAvail: number;
    readonly dayLearnAvail: number;
    readonly reviewAvail: number;
    readonly intradayDueAts: readonly number[];
  } {
    const cached = subtreeAvail.get(deckId);
    if (cached) {
      return cached;
    }

    let rawNewSum = directNew.get(deckId) ?? 0;
    let rawDayLearnSum = directDayLearn.get(deckId) ?? 0;
    let rawReviewSum = directReview.get(deckId) ?? 0;
    const allIntradayDueAts: number[] = [...(directIntradayDueAts.get(deckId) ?? [])];

    for (const childId of ctx.childrenByParentId.get(deckId) ?? []) {
      const child = visitBottomUp(childId);
      rawNewSum += child.newAvail;
      rawDayLearnSum += child.dayLearnAvail;
      rawReviewSum += child.reviewAvail;
      for (const dueAt of child.intradayDueAts) {
        allIntradayDueAts.push(dueAt);
      }
    }

    const own = ctx.ownRemainingByDeckId.get(deckId) ?? { newRemaining: 0, reviewRemaining: 0 };
    const newAvail = Math.min(own.newRemaining, rawNewSum);
    const dayLearnAvail = Math.min(own.reviewRemaining, rawDayLearnSum);
    const reviewAvail = Math.min(Math.max(0, own.reviewRemaining - dayLearnAvail), rawReviewSum);

    const entry = {
      newAvail,
      dayLearnAvail,
      reviewAvail,
      intradayDueAts: allIntradayDueAts,
    };
    subtreeAvail.set(deckId, entry);
    return entry;
  }

  for (const deckId of ctx.activeDecksById.keys()) {
    visitBottomUp(deckId);
  }

  // Top-down ancestor cap ("Limits Start From Top") + studied-deck learnAheadMinutes evaluation
  const result = new Map<string, DeckStudyCounts>();

  for (const deckId of ctx.activeDecksById.keys()) {
    const avail = subtreeAvail.get(deckId);
    const effective = ctx.effectiveByDeckId.get(deckId);
    if (!avail || !effective) {
      continue;
    }
    const chain = ctx.ancestorChainByDeckId.get(deckId) ?? [deckId];
    let minAncestorNew = Number.POSITIVE_INFINITY;
    let minAncestorReview = Number.POSITIVE_INFINITY;

    for (const ancestorId of chain) {
      const own = ctx.ownRemainingByDeckId.get(ancestorId);
      if (own) {
        minAncestorNew = Math.min(minAncestorNew, own.newRemaining);
        minAncestorReview = Math.min(minAncestorReview, own.reviewRemaining);
      }
    }

    const learnAheadCutoff = input.now + effective.preset.learnAheadMinutes * MS_PER_MINUTE;
    let intradayCount = 0;
    for (const dueAt of avail.intradayDueAts) {
      if (dueAt <= learnAheadCutoff) {
        intradayCount += 1;
      }
    }

    const newCount = Math.min(avail.newAvail, minAncestorNew);
    const cappedDayLearn = Math.min(avail.dayLearnAvail, minAncestorReview);
    const dueCount = Math.min(avail.reviewAvail, Math.max(0, minAncestorReview - cappedDayLearn));
    const learnCount = intradayCount + cappedDayLearn;

    result.set(deckId, {
      newCount,
      learnCount,
      dueCount,
      totalDue: newCount + learnCount + dueCount,
    });
  }

  return result;
}

/**
 * Builds the deterministic ordered study queue for `targetDeckId` (including its descendant subdecks),
 * enforcing orthogonal exclusions, Anki v3 "Limits Start From Top" across all ancestor Decks,
 * studied-Deck display sort orders & `newCardMix`, and learn-ahead priority.
 */
export function buildStudyQueue(input: BuildStudyQueueInput): StudyQueueResult {
  const ctx = buildHierarchyContext(input);
  const targetEffective = ctx.effectiveByDeckId.get(input.targetDeckId);
  if (!ctx.activeDecksById.has(input.targetDeckId) || !targetEffective) {
    throw new Error(`Active target Deck "${input.targetDeckId}" not found.`);
  }

  const targetPreset = targetEffective.preset;
  const subtreeDeckIds = collectSubtreeDeckIds(input.targetDeckId, ctx.childrenByParentId);
  const learnAheadCutoff = input.now + targetPreset.learnAheadMinutes * MS_PER_MINUTE;

  const intradayDue: SchedulerCardInput[] = [];
  const learnAhead: SchedulerCardInput[] = [];
  const waitingLearning: SchedulerCardInput[] = [];
  const dayLearnCandidates: SchedulerCardInput[] = [];
  const reviewCandidates: SchedulerCardInput[] = [];
  const newCandidates: SchedulerCardInput[] = [];

  for (const card of input.cards) {
    if (!subtreeDeckIds.has(card.deckId)) {
      continue;
    }
    if (!isCardEligibleForHomeDeckStudy(card, ctx.currentStudyDay, ctx.activeDecksById)) {
      continue;
    }
    const sched = card.scheduling;
    if (sched.state === "new") {
      newCandidates.push(card);
    } else if (isIntradayLearningCard(sched) && sched.dueAt !== null) {
      const dueAt = sched.dueAt;
      if (dueAt <= input.now) {
        intradayDue.push(card);
      } else if (dueAt <= learnAheadCutoff || input.includeWaitingLearning === true) {
        learnAhead.push(card);
      } else {
        waitingLearning.push(card);
      }
    } else if (isInterdayLearningCard(sched) && sched.dueDay !== null) {
      if (compareStudyDays(sched.dueDay, ctx.currentStudyDay) <= 0) {
        dayLearnCandidates.push(card);
      }
    } else if (sched.state === "review") {
      if (sched.dueDay !== null && compareStudyDays(sched.dueDay, ctx.currentStudyDay) <= 0) {
        reviewCandidates.push(card);
      }
    }
  }

  // 1. Sort intraday queues by earliest `dueAt`, tie-break by `cardId`
  const compareByDueAt = (a: SchedulerCardInput, b: SchedulerCardInput) => {
    const diff = (a.scheduling.dueAt ?? 0) - (b.scheduling.dueAt ?? 0);
    return diff !== 0 ? diff : compareStrings(a.id, b.id);
  };
  intradayDue.sort(compareByDueAt);
  learnAhead.sort(compareByDueAt);
  waitingLearning.sort(compareByDueAt);

  // 2. Sort DayLearn candidates by dueDay asc, tie-break by cardId
  dayLearnCandidates.sort((a, b) => {
    const byDay = compareStudyDays(
      a.scheduling.dueDay ?? ctx.currentStudyDay,
      b.scheduling.dueDay ?? ctx.currentStudyDay,
    );
    return byDay !== 0 ? byDay : compareStrings(a.id, b.id);
  });

  // 3. Sort review candidates according to studied target Deck's preset `reviewSortOrder`
  const retrievabilityCache = new Map<string, number>();
  const getCardRetrievability = (card: SchedulerCardInput): number => {
    const cached = retrievabilityCache.get(card.id);
    if (cached !== undefined) {
      return cached;
    }
    const homePreset = ctx.effectiveByDeckId.get(card.deckId)?.preset ?? targetPreset;
    const r = computeRetrievability(card.scheduling, homePreset, ctx.currentStudyDay) ?? 0;
    retrievabilityCache.set(card.id, r);
    return r;
  };

  reviewCandidates.sort((a, b) => {
    const dayA = a.scheduling.dueDay ?? ctx.currentStudyDay;
    const dayB = b.scheduling.dueDay ?? ctx.currentStudyDay;
    switch (targetPreset.reviewSortOrder) {
      case "random": {
        const ka = deterministicSortKey(ctx.currentStudyDay, a.id);
        const kb = deterministicSortKey(ctx.currentStudyDay, b.id);
        return ka !== kb ? ka - kb : compareStrings(a.id, b.id);
      }
      case "due_then_random": {
        const byDay = compareStudyDays(dayA, dayB);
        if (byDay !== 0) return byDay;
        const ka = deterministicSortKey(ctx.currentStudyDay, a.id);
        const kb = deterministicSortKey(ctx.currentStudyDay, b.id);
        return ka !== kb ? ka - kb : compareStrings(a.id, b.id);
      }
      case "due_then_ascending_retrievability": {
        const byDay = compareStudyDays(dayA, dayB);
        if (byDay !== 0) return byDay;
        const ra = getCardRetrievability(a);
        const rb = getCardRetrievability(b);
        return ra !== rb ? ra - rb : compareStrings(a.id, b.id);
      }
      case "due_then_descending_retrievability": {
        const byDay = compareStudyDays(dayA, dayB);
        if (byDay !== 0) return byDay;
        const ra = getCardRetrievability(a);
        const rb = getCardRetrievability(b);
        return ra !== rb ? rb - ra : compareStrings(a.id, b.id);
      }
      case "ascending_intervals": {
        const ivlA = a.scheduling.scheduledDays ?? 0;
        const ivlB = b.scheduling.scheduledDays ?? 0;
        if (ivlA !== ivlB) return ivlA - ivlB;
        const byDay = compareStudyDays(dayA, dayB);
        return byDay !== 0 ? byDay : compareStrings(a.id, b.id);
      }
      case "descending_intervals": {
        const ivlA = a.scheduling.scheduledDays ?? 0;
        const ivlB = b.scheduling.scheduledDays ?? 0;
        if (ivlA !== ivlB) return ivlB - ivlA;
        const byDay = compareStudyDays(dayA, dayB);
        return byDay !== 0 ? byDay : compareStrings(a.id, b.id);
      }
      default: {
        const exhaustive: never = targetPreset.reviewSortOrder;
        return exhaustive;
      }
    }
  });

  // 4. Sort new candidates according to studied target Deck's preset `newSortOrder`
  newCandidates.sort((a, b) => {
    if (targetPreset.newSortOrder === "random") {
      const ka = deterministicSortKey(ctx.currentStudyDay, a.id);
      const kb = deterministicSortKey(ctx.currentStudyDay, b.id);
      return ka !== kb ? ka - kb : compareStrings(a.id, b.id);
    }
    const byPos = a.scheduling.newPosition - b.scheduling.newPosition;
    return byPos !== 0 ? byPos : compareStrings(a.id, b.id);
  });

  // 5. Enforce Anki v3 "Limits Start From Top" using mutable remaining ancestor budgets
  const remainingNew = new Map<string, number>();
  const remainingReview = new Map<string, number>();
  for (const [deckId, rem] of ctx.ownRemainingByDeckId.entries()) {
    remainingNew.set(deckId, rem.newRemaining);
    remainingReview.set(deckId, rem.reviewRemaining);
  }

  function tryConsumeBudget(homeDeckId: string, budgetMap: Map<string, number>): boolean {
    const chain = ctx.ancestorChainByDeckId.get(homeDeckId);
    if (!chain) {
      return false;
    }
    for (const ancestorId of chain) {
      if ((budgetMap.get(ancestorId) ?? 0) <= 0) {
        return false;
      }
    }
    for (const ancestorId of chain) {
      budgetMap.set(ancestorId, (budgetMap.get(ancestorId) ?? 0) - 1);
    }
    return true;
  }

  const admittedDayLearn: StudyQueueItem[] = [];
  for (const card of dayLearnCandidates) {
    if (tryConsumeBudget(card.deckId, remainingReview)) {
      admittedDayLearn.push({
        cardId: card.id,
        homeDeckId: card.deckId,
        bucket: "interday_learn",
      });
    }
  }

  const admittedReviews: StudyQueueItem[] = [];
  for (const card of reviewCandidates) {
    if (tryConsumeBudget(card.deckId, remainingReview)) {
      admittedReviews.push({
        cardId: card.id,
        homeDeckId: card.deckId,
        bucket: "review",
      });
    }
  }

  const admittedNew: StudyQueueItem[] = [];
  for (const card of newCandidates) {
    if (tryConsumeBudget(card.deckId, remainingNew)) {
      admittedNew.push({
        cardId: card.id,
        homeDeckId: card.deckId,
        bucket: "new",
      });
    }
  }

  const intradayDueItems: StudyQueueItem[] = intradayDue.map((card) => ({
    cardId: card.id,
    homeDeckId: card.deckId,
    bucket: "intraday_due",
  }));

  const interdayStream = mixInterdayStreams(
    [...admittedDayLearn, ...admittedReviews],
    admittedNew,
    targetPreset.newCardMix,
  );

  const learnAheadItems: StudyQueueItem[] = learnAhead.map((card) => ({
    cardId: card.id,
    homeDeckId: card.deckId,
    bucket: "learn_ahead",
  }));

  const items: StudyQueueItem[] = [...intradayDueItems, ...interdayStream, ...learnAheadItems];
  const learnCount = intradayDueItems.length + learnAheadItems.length + admittedDayLearn.length;
  const dueCount = admittedReviews.length;
  const newCount = admittedNew.length;

  return {
    targetDeckId: input.targetDeckId,
    studyDay: ctx.currentStudyDay,
    items,
    nextCardId: items[0]?.cardId ?? null,
    counts: {
      newCount,
      learnCount,
      dueCount,
      totalDue: newCount + learnCount + dueCount,
    },
    nextWaitingLearningDueAt: waitingLearning[0]?.scheduling.dueAt ?? null,
    waitingLearningCardIds: waitingLearning.map((c) => c.id),
  };
}
