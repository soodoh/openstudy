import type { Card, CardQueueState, Deck, DeckPreset, StudyDay } from "@openstudy/domain";
import { MATURE_INTERVAL_DAYS } from "./maturity";
import {
  type CardCountBucket,
  type CardCounts,
  type CardQueueBucket,
  type ExamDeadlineWorkload,
  type FsrsDistributions,
  type FsrsPopulationCard,
  type FutureDue,
  type FutureDueBucket,
  summarizeExamDeadlines,
  summarizeFsrsDistributions,
} from "./stats-summaries";
import { addStudyDays, compareStudyDays } from "./study-day";

// Card Counts, Future Due, and FSRS distributions computed from structured Collection data,
// matching the Instance's M6 Stats queries for the Collection and Deck scopes.

export type CardStatsScope =
  | { readonly kind: "collection" }
  | { readonly kind: "deck"; readonly deckId: string };

export interface CardStatsSource {
  readonly cards: readonly Card[];
  readonly decks: readonly Deck[];
  readonly deckPresets: readonly DeckPreset[];
}

export type CardStatsResult =
  | {
      readonly status: "ready";
      readonly cardCounts: CardCounts;
      readonly futureDue: FutureDue;
      readonly fsrsDistributions: FsrsDistributions;
    }
  | { readonly status: "deck_not_found" };

const queueBucketByState = {
  new: () => "new",
  learning: () => "learning",
  relearning: () => "learning",
  review: (scheduledDays) =>
    scheduledDays !== null && scheduledDays >= MATURE_INTERVAL_DAYS ? "mature" : "young",
} satisfies Record<CardQueueState, (scheduledDays: number | null) => CardQueueBucket>;

function cardQueueBucket({ scheduling }: Card): CardQueueBucket {
  return queueBucketByState[scheduling.state](scheduling.scheduledDays);
}

/** Burial is inclusive of `buriedUntilDay`, as in `isCardBuried`. */
function isBuriedOn({ scheduling }: Card, today: StudyDay) {
  return scheduling.buriedUntilDay !== null && scheduling.buriedUntilDay >= today;
}

function activeSubtreeIds(decks: readonly Deck[], rootDeckId: string): Set<string> | null {
  const active = decks.filter(({ trashedAt }) => trashedAt === null);
  if (!active.some(({ id }) => id === rootDeckId)) return null;
  const childrenByParent = new Map<string, string[]>();
  for (const { id, parentDeckId } of active) {
    if (parentDeckId === null) continue;
    childrenByParent.set(parentDeckId, [...(childrenByParent.get(parentDeckId) ?? []), id]);
  }
  const subtree = new Set([rootDeckId]);
  for (const id of subtree) {
    for (const childId of childrenByParent.get(id) ?? []) subtree.add(childId);
  }
  return subtree;
}

function countCards(cards: readonly Card[], today: StudyDay): CardCounts {
  const countsByBucket: Record<CardCountBucket, number> = {
    suspended: 0,
    buried: 0,
    new: 0,
    learning: 0,
    young: 0,
    mature: 0,
  };
  let relearningCount = 0;
  for (const card of cards) {
    // Suspension takes precedence over burial, which takes precedence over the queue bucket.
    const bucket = card.scheduling.suspended
      ? "suspended"
      : isBuriedOn(card, today)
        ? "buried"
        : cardQueueBucket(card);
    countsByBucket[bucket]++;
    if (bucket === "learning" && card.scheduling.state === "relearning") relearningCount++;
  }
  return {
    totalCards: cards.length,
    totalNotes: new Set(cards.map(({ noteId }) => noteId)).size,
    countsByBucket,
    relearningCount,
  };
}

/** When a scheduled Card is next available, as the Instance's Future Due timing computes it. */
function futureDueTiming(card: Card, today: StudyDay) {
  const { state, dueAt, dueDay, buriedUntilDay } = card.scheduling;
  const scheduledDay =
    (state === "learning" || state === "relearning") && dueAt !== null ? today : dueDay;
  const availableDay =
    buriedUntilDay !== null && isBuriedOn(card, today) ? addStudyDays(buriedUntilDay, 1) : today;
  if (scheduledDay === null) return { studyDay: null, overdue: false };
  return {
    studyDay: compareStudyDays(availableDay, scheduledDay) > 0 ? availableDay : scheduledDay,
    overdue: scheduledDay < today && availableDay === today,
  };
}

function compareNullableStudyDays(a: StudyDay | null, b: StudyDay | null) {
  if (a === null || b === null) return a === b ? 0 : a === null ? -1 : 1;
  return compareStudyDays(a, b);
}

function forecastFutureDue(
  cards: readonly Card[],
  decks: readonly Deck[],
  scope: CardStatsScope,
  today: StudyDay,
): FutureDue {
  const byStudyDay = new Map<StudyDay | null, { bucket: FutureDueBucket; reviewLoad: number }>();
  const workloadByHomeDeckId = new Map<string, ExamDeadlineWorkload>();
  for (const card of cards) {
    const { suspended, state, scheduledDays } = card.scheduling;
    const timing = state === "new" ? null : futureDueTiming(card, today);
    const workload = workloadByHomeDeckId.get(card.deckId) ?? {
      newCount: 0,
      overdueCount: 0,
      scheduledCount: 0,
    };
    const eligible = !suspended;
    workloadByHomeDeckId.set(card.deckId, {
      newCount: workload.newCount + Number(eligible && timing === null),
      overdueCount: workload.overdueCount + Number(eligible && timing?.overdue === true),
      scheduledCount:
        workload.scheduledCount +
        Number(eligible && timing !== null && timing.studyDay !== null && !timing.overdue),
    });
    if (!eligible || timing === null) continue;

    const group = byStudyDay.get(timing.studyDay) ?? {
      bucket: { studyDay: timing.studyDay ?? today, overdue: 0, learning: 0, young: 0, mature: 0 },
      reviewLoad: 0,
    };
    const bucket = timing.overdue ? "overdue" : cardQueueBucket(card);
    if (bucket !== "new") group.bucket = { ...group.bucket, [bucket]: group.bucket[bucket] + 1 };
    if (state === "review" && scheduledDays !== null && scheduledDays > 0) {
      group.reviewLoad += 1 / scheduledDays;
    }
    byStudyDay.set(timing.studyDay, group);
  }
  // Group like the Instance's query (unscheduled Cards first) so the load sums in the same order.
  const groups = [...byStudyDay].sort(([a], [b]) => compareNullableStudyDays(a, b));
  let averageDailyReviewLoad = 0;
  const buckets: FutureDueBucket[] = [];
  for (const [studyDay, { bucket, reviewLoad }] of groups) {
    averageDailyReviewLoad += reviewLoad;
    if (studyDay !== null) buckets.push(bucket);
  }
  return {
    buckets,
    averageDailyReviewLoad,
    examDeadlines: summarizeExamDeadlines({
      activeDecks: decks.filter(({ trashedAt }) => trashedAt === null),
      scopeDeckId: scope.kind === "deck" ? scope.deckId : null,
      requireScopedCards: false,
      currentStudyDay: today,
      workloadByHomeDeckId: () => workloadByHomeDeckId,
    }),
  };
}

function fsrsPopulation(
  cards: readonly Card[],
  decks: readonly Deck[],
  includeSuspended: boolean,
): FsrsPopulationCard[] {
  const presetIdByDeckId = new Map(decks.map(({ id, presetId }) => [id, presetId]));
  return cards.flatMap(({ deckId, scheduling }) => {
    const presetId = presetIdByDeckId.get(deckId);
    if (presetId === undefined || scheduling.state === "new") return [];
    if (scheduling.suspended && !includeSuspended) return [];
    return [{ ...scheduling, presetId }];
  });
}

export function computeCardStats(
  source: CardStatsSource,
  scope: CardStatsScope,
  currentStudyDay: StudyDay,
  { includeSuspended = false }: { readonly includeSuspended?: boolean } = {},
): CardStatsResult {
  let cards = source.cards.filter(({ trashedAt }) => trashedAt === null);
  if (scope.kind === "deck") {
    const subtree = activeSubtreeIds(source.decks, scope.deckId);
    if (!subtree) return { status: "deck_not_found" };
    cards = cards.filter(({ deckId }) => subtree.has(deckId));
  }
  return {
    status: "ready",
    cardCounts: countCards(cards, currentStudyDay),
    futureDue: forecastFutureDue(cards, source.decks, scope, currentStudyDay),
    fsrsDistributions: summarizeFsrsDistributions(
      fsrsPopulation(cards, source.decks, includeSuspended),
      (presetId) => {
        const preset = source.deckPresets.find(({ id }) => id === presetId);
        if (!preset) throw new Error(`Deck Preset "${presetId}" not found.`);
        return preset.config;
      },
      currentStudyDay,
    ),
  };
}
