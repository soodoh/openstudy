import {
  type CardQueueState,
  DEFAULT_DAY_ROLLOVER_HOUR,
  DEFAULT_DECK_PRESET_CONFIG,
  DEFAULT_TIMEZONE,
  type Deck,
  type DeckPresetConfig,
  type ReviewKind,
  type SchedulingState,
  type StudyDay,
} from "@openstudy/domain";
import {
  computeDeckSubtreeCounts,
  type DeckDailyUsage,
  getStudyDay,
  getStudyDayStartAt,
  isCardBuried,
  isInterdayLearningCard,
  type SchedulerCardInput,
  type SchedulerPresetInput,
  type StudyDayContext,
} from "@openstudy/scheduler";

export interface DeckCountCardInput {
  readonly id: string;
  readonly noteId?: string;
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
  readonly stateBeforeScheduling?: SchedulingState | null;
}

export interface DeckRollupCounts {
  readonly newCount: number;
  readonly learnCount: number;
  readonly dueCount: number;
  readonly totalCards: number;
}

export interface ComputeDeckTreeCountsInput {
  readonly studyDay: StudyDay;
  readonly now?: number;
  readonly studyDayContext?: StudyDayContext;
  readonly decks: readonly Deck[];
  readonly presetsById: ReadonlyMap<string, DeckPresetConfig>;
  readonly cards: readonly DeckCountCardInput[];
  readonly reviewsToday: readonly DeckCountReviewInput[];
}

/**
 * Computes the canonical `YYYY-MM-DD` Study Day for `(nowMs, timezone, dayRolloverHour)`
 * via `@openstudy/scheduler`'s `getStudyDay`, falling back to UTC on invalid timezone strings.
 */
export function computeStudyDay(
  nowMs: number,
  timezone: string = DEFAULT_TIMEZONE,
  dayRolloverHour: number = DEFAULT_DAY_ROLLOVER_HOUR,
): StudyDay {
  try {
    return getStudyDay(nowMs, { timezone, dayRolloverHour });
  } catch {
    return getStudyDay(nowMs, { timezone: DEFAULT_TIMEZONE, dayRolloverHour });
  }
}

function summarizeDailyUsageByDeckId(
  reviewsToday: readonly DeckCountReviewInput[],
): Map<string, DeckDailyUsage> {
  const usage = new Map<string, { newCount: number; reviewCount: number }>();

  for (const rev of reviewsToday) {
    if (rev.undoneAt !== null || rev.deckId === null) {
      continue;
    }
    if (rev.kind === "cram" || rev.kind === "manual" || rev.kind === "rescheduled") {
      continue;
    }

    let entry = usage.get(rev.deckId);
    if (!entry) {
      entry = { newCount: 0, reviewCount: 0 };
      usage.set(rev.deckId, entry);
    }

    const isInterdayLearn =
      rev.isInterdayLearn === true ||
      (rev.stateBeforeScheduling ? isInterdayLearningCard(rev.stateBeforeScheduling) : false);

    if (rev.cardStateBefore === "new") {
      entry.newCount += 1;
    } else if (rev.cardStateBefore === "review" || isInterdayLearn) {
      entry.reviewCount += 1;
    }
  }

  return usage;
}

function computeSubtreeTotalCards(
  activeDecks: readonly Deck[],
  cards: readonly DeckCountCardInput[],
): Map<string, number> {
  const activeById = new Map(activeDecks.map((d) => [d.id, d]));
  const childrenByParent = new Map<string | null, string[]>();
  const directTotals = new Map<string, number>();

  for (const deck of activeDecks) {
    directTotals.set(deck.id, 0);
    const parentId =
      deck.parentDeckId !== null && activeById.has(deck.parentDeckId) ? deck.parentDeckId : null;
    const list = childrenByParent.get(parentId);
    if (list) {
      list.push(deck.id);
    } else {
      childrenByParent.set(parentId, [deck.id]);
    }
  }

  for (const card of cards) {
    if (card.trashedAt !== null || !activeById.has(card.deckId)) {
      continue;
    }
    directTotals.set(card.deckId, (directTotals.get(card.deckId) ?? 0) + 1);
  }

  const rollup = new Map<string, number>();
  function visit(deckId: string): number {
    const cached = rollup.get(deckId);
    if (cached !== undefined) {
      return cached;
    }
    let total = directTotals.get(deckId) ?? 0;
    for (const childId of childrenByParent.get(deckId) ?? []) {
      total += visit(childId);
    }
    rollup.set(deckId, total);
    return total;
  }

  for (const deck of activeDecks) {
    visit(deck.id);
  }
  return rollup;
}

/**
 * Computes rolled-up counts of actively buried eligible Cards (manual + sibling, excluding
 * trashed, suspended, and Filtered Deck Cards) per active Deck subtree on `studyDay`.
 */
export function computeSubtreeBuriedCounts(
  decks: readonly Deck[],
  cards: readonly DeckCountCardInput[],
  studyDay: StudyDay,
): Map<string, number> {
  const activeDecks = decks.filter((deck) => deck.trashedAt === null);
  const activeById = new Map(activeDecks.map((d) => [d.id, d]));
  const childrenByParent = new Map<string | null, string[]>();
  const directBuried = new Map<string, number>();

  for (const deck of activeDecks) {
    directBuried.set(deck.id, 0);
    const parentId =
      deck.parentDeckId !== null && activeById.has(deck.parentDeckId) ? deck.parentDeckId : null;
    const list = childrenByParent.get(parentId);
    if (list) {
      list.push(deck.id);
    } else {
      childrenByParent.set(parentId, [deck.id]);
    }
  }

  for (const card of cards) {
    if (card.trashedAt !== null || !activeById.has(card.deckId)) {
      continue;
    }
    const sched = card.scheduling;
    if (sched.suspended || sched.filteredDeckId !== null) {
      continue;
    }
    if (isCardBuried(sched, studyDay)) {
      directBuried.set(card.deckId, (directBuried.get(card.deckId) ?? 0) + 1);
    }
  }

  const rollup = new Map<string, number>();
  function visit(deckId: string): number {
    const cached = rollup.get(deckId);
    if (cached !== undefined) {
      return cached;
    }
    let total = directBuried.get(deckId) ?? 0;
    for (const childId of childrenByParent.get(deckId) ?? []) {
      total += visit(childId);
    }
    rollup.set(deckId, total);
    return total;
  }

  for (const deck of activeDecks) {
    visit(deck.id);
  }
  return rollup;
}

/**
 * Computes rolled-up `New` / `Learn` / `Due` / `totalCards` counts for every active Deck in a
 * Collection by delegating directly to `@openstudy/scheduler`'s `computeDeckSubtreeCounts`,
 * guaranteeing exact parity with `buildStudyQueue` across DST, learn-ahead, buried siblings,
 * daily usage, Deck overrides, and Anki v3 "Limits Start From Top".
 */
export function computeDeckTreeCounts(
  input: ComputeDeckTreeCountsInput,
): Map<string, DeckRollupCounts> {
  const studyDayContext: StudyDayContext = input.studyDayContext ?? {
    timezone: DEFAULT_TIMEZONE,
    dayRolloverHour: DEFAULT_DAY_ROLLOVER_HOUR,
  };
  const now = input.now ?? getStudyDayStartAt(input.studyDay, studyDayContext) + 60_000;

  const activeDecks = input.decks.filter((deck) => deck.trashedAt === null);

  // Ensure every referenced preset ID resolves even if a fallback preset config is needed
  const presetsList: SchedulerPresetInput[] = [];
  const seenPresetIds = new Set<string>();
  for (const [id, config] of input.presetsById.entries()) {
    presetsList.push({ id, config });
    seenPresetIds.add(id);
  }
  for (const deck of activeDecks) {
    if (!seenPresetIds.has(deck.presetId)) {
      presetsList.push({ id: deck.presetId, config: DEFAULT_DECK_PRESET_CONFIG });
      seenPresetIds.add(deck.presetId);
    }
  }

  const schedulerCards: SchedulerCardInput[] = input.cards.map((card) => ({
    id: card.id,
    noteId: card.noteId ?? `note-${card.id}`,
    deckId: card.deckId,
    scheduling: card.scheduling,
    trashedAt: card.trashedAt,
  }));

  const dailyUsageByDeckId = summarizeDailyUsageByDeckId(input.reviewsToday);

  const schedulerCounts = computeDeckSubtreeCounts({
    decks: activeDecks,
    presets: presetsList,
    cards: schedulerCards,
    now,
    studyDayContext,
    dailyUsageByDeckId,
  });

  const totalCardsByDeckId = computeSubtreeTotalCards(activeDecks, input.cards);
  const result = new Map<string, DeckRollupCounts>();

  for (const deck of activeDecks) {
    const sc = schedulerCounts.get(deck.id) ?? {
      newCount: 0,
      learnCount: 0,
      dueCount: 0,
      totalDue: 0,
    };
    result.set(deck.id, {
      newCount: sc.newCount,
      learnCount: sc.learnCount,
      dueCount: sc.dueCount,
      totalCards: totalCardsByDeckId.get(deck.id) ?? 0,
    });
  }

  return result;
}
