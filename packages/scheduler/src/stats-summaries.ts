import {
  type Deck,
  type DeckPresetConfig,
  getDeckAncestorIds,
  resolveDeckPath,
  type SchedulingState,
  type StudyDay,
} from "@openstudy/domain";
import { resolveEffectiveExamDeadline } from "./exam-deadline";
import { computeRetrievability } from "./fsrs";
import { diffStudyDays } from "./study-day";

// M6 Stats result shapes and the pure summaries shared by the Instance's SQL queries and the
// offline shell's local computation, so both report the same metrics.

export type CardQueueBucket = "new" | "learning" | "young" | "mature";
export type CardCountBucket = "suspended" | "buried" | CardQueueBucket;

export interface CardCounts {
  readonly totalCards: number;
  readonly totalNotes: number;
  readonly countsByBucket: Readonly<Record<CardCountBucket, number>>;
  readonly relearningCount: number;
}

export interface FutureDueBucket {
  readonly studyDay: StudyDay;
  readonly overdue: number;
  readonly learning: number;
  readonly young: number;
  readonly mature: number;
}

export interface FutureDueExamDeadline {
  readonly sourceDeckId: string;
  readonly deckPath: string;
  readonly targetDate: StudyDay;
  readonly daysUntilTarget: number;
  readonly newCount: number;
  readonly overdueCount: number;
  readonly scheduledCount: number;
}

export interface FutureDue {
  readonly buckets: readonly FutureDueBucket[];
  readonly averageDailyReviewLoad: number;
  readonly examDeadlines: readonly FutureDueExamDeadline[];
}

export interface FsrsHistogramBin {
  readonly lowerBound: number;
  readonly upperBound: number | null;
  readonly count: number;
}

export interface FsrsDistributions {
  readonly initializedCount: number;
  readonly awaitingInitializationCount: number;
  readonly medianStability: number | null;
  readonly meanStability: number | null;
  readonly meanDifficulty: number | null;
  readonly averageRetrievability: number | null;
  readonly estimatedTotalKnowledge: number;
  readonly stabilityBins: readonly FsrsHistogramBin[];
  readonly difficultyBins: readonly FsrsHistogramBin[];
  readonly retrievabilityBins: readonly FsrsHistogramBin[];
}

const STABILITY_BOUNDS = [0, 1, 7, 30, 90, 365];
const DIFFICULTY_BOUNDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const RETRIEVABILITY_BOUNDS = Array.from({ length: 21 }, (_, index) => index / 20);

function createHistogram(bounds: readonly number[], openEnded = false) {
  const bins = bounds.slice(0, openEnded ? bounds.length : -1).map((lowerBound, index) => ({
    lowerBound,
    upperBound: bounds[index + 1] ?? null,
    count: 0,
  }));
  return {
    bins,
    add(value: number) {
      // Ranges are lower-inclusive, with the last bin also including the scale maximum.
      const bin =
        bins.find(({ upperBound }) => upperBound === null || value < upperBound) ?? bins.at(-1);
      if (bin) bin.count++;
    },
  };
}

function median(values: number[]): number | null {
  values.sort((a, b) => a - b);
  const lower = values[Math.floor((values.length - 1) / 2)];
  const upper = values[Math.floor(values.length / 2)];
  return lower === undefined || upper === undefined ? null : (lower + upper) / 2;
}

/** A non-New Card in the FSRS population, with its Home Deck's assigned Deck Preset. */
export interface FsrsPopulationCard
  extends Pick<SchedulingState, "state" | "stability" | "difficulty" | "lastReviewStudyDay"> {
  readonly presetId: string;
}

export function summarizeFsrsDistributions(
  population: readonly FsrsPopulationCard[],
  presetConfig: (presetId: string) => DeckPresetConfig,
  currentStudyDay: StudyDay,
): FsrsDistributions {
  const presetById = new Map<string, DeckPresetConfig>();
  const stability = createHistogram(STABILITY_BOUNDS, true);
  const difficulty = createHistogram(DIFFICULTY_BOUNDS);
  const retrievability = createHistogram(RETRIEVABILITY_BOUNDS);
  const stabilities: number[] = [];
  let stabilitySum = 0;
  let difficultySum = 0;
  let estimatedTotalKnowledge = 0;
  for (const card of population) {
    if (card.stability === null || card.stability <= 0 || card.difficulty === null) continue;

    // Home Deck overrides cannot change FSRS weights, so use the assigned preset directly.
    let preset = presetById.get(card.presetId);
    if (!preset) {
      preset = presetConfig(card.presetId);
      presetById.set(card.presetId, preset);
    }
    const probability = computeRetrievability(card, preset, currentStudyDay);
    if (probability === null) continue;
    stabilities.push(card.stability);
    stabilitySum += card.stability;
    difficultySum += card.difficulty;
    estimatedTotalKnowledge += probability;
    stability.add(card.stability);
    difficulty.add(card.difficulty);
    retrievability.add(probability);
  }
  const initializedCount = stabilities.length;
  return {
    initializedCount,
    awaitingInitializationCount: population.length - initializedCount,
    medianStability: median(stabilities),
    meanStability: initializedCount ? stabilitySum / initializedCount : null,
    meanDifficulty: initializedCount ? difficultySum / initializedCount : null,
    averageRetrievability: initializedCount ? estimatedTotalKnowledge / initializedCount : null,
    estimatedTotalKnowledge,
    stabilityBins: stability.bins,
    difficultyBins: difficulty.bins,
    retrievabilityBins: retrievability.bins,
  };
}

export interface ExamDeadlineWorkload {
  readonly newCount: number;
  readonly overdueCount: number;
  readonly scheduledCount: number;
}

export interface SummarizeExamDeadlinesInput {
  readonly activeDecks: readonly Deck[];
  /** Root of a Deck scope; `null` for scopes not limited to a Deck subtree. */
  readonly scopeDeckId: string | null;
  /** Search scope keeps only deadlines whose Decks have a scoped Card. */
  readonly requireScopedCards: boolean;
  readonly currentStudyDay: StudyDay;
  /** Scoped active Card workload by Home Deck; a Home Deck with any scoped Card has an entry. */
  readonly workloadByHomeDeckId: () => ReadonlyMap<string, ExamDeadlineWorkload>;
}

export function summarizeExamDeadlines({
  activeDecks,
  scopeDeckId,
  requireScopedCards,
  currentStudyDay,
  workloadByHomeDeckId,
}: SummarizeExamDeadlinesInput): FutureDueExamDeadline[] {
  if (!activeDecks.some((deck) => deck.overrides?.examDeadline)) return [];

  const decksById = new Map(activeDecks.map((deck) => [deck.id, deck]));
  const sourceIdByHomeDeck = new Map<string, string>();
  const summaries = new Map<string, FutureDueExamDeadline>();
  for (const deck of activeDecks) {
    const ancestorIds = getDeckAncestorIds(deck.id, decksById);
    if (ancestorIds.some((id) => !decksById.has(id))) continue;
    if (scopeDeckId !== null && deck.id !== scopeDeckId && !ancestorIds.includes(scopeDeckId)) {
      continue;
    }
    // Resolve before filtering by date: a past override still supersedes its ancestor's deadline.
    const resolved = resolveEffectiveExamDeadline(deck.id, decksById);
    if (!resolved || resolved.examDeadline.targetDate <= currentStudyDay) continue;
    const {
      sourceDeckId,
      examDeadline: { targetDate },
    } = resolved;
    sourceIdByHomeDeck.set(deck.id, sourceDeckId);
    if (!summaries.has(sourceDeckId)) {
      summaries.set(sourceDeckId, {
        sourceDeckId,
        deckPath: resolveDeckPath(sourceDeckId, decksById),
        targetDate,
        daysUntilTarget: diffStudyDays(currentStudyDay, targetDate),
        newCount: 0,
        overdueCount: 0,
        scheduledCount: 0,
      });
    }
  }
  if (summaries.size === 0) return [];

  const matchedSources = new Set<string>();
  for (const [homeDeckId, { newCount, overdueCount, scheduledCount }] of workloadByHomeDeckId()) {
    const sourceDeckId = sourceIdByHomeDeck.get(homeDeckId);
    if (sourceDeckId === undefined) continue;
    const summary = summaries.get(sourceDeckId);
    if (!summary) continue;
    matchedSources.add(sourceDeckId);
    summaries.set(sourceDeckId, {
      ...summary,
      newCount: summary.newCount + newCount,
      overdueCount: summary.overdueCount + overdueCount,
      scheduledCount: summary.scheduledCount + scheduledCount,
    });
  }

  return [...summaries.values()]
    .filter(({ sourceDeckId }) => !requireScopedCards || matchedSources.has(sourceDeckId))
    .sort((a, b) => a.daysUntilTarget - b.daysUntilTarget || a.deckPath.localeCompare(b.deckPath));
}
