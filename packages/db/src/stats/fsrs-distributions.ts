import type { DeckPresetConfig } from "@openstudy/domain";
import { computeRetrievability } from "@openstudy/scheduler";
import { and, eq, ne } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { mapDeckPresetRow } from "../row-mappers";
import { cards, deckPresets, decks } from "../schema";
import type { ResolvedStatsScope } from "./scope";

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

export function queryFsrsDistributions(
  connection: OpenStudyDatabase,
  scope: ResolvedStatsScope,
  includeSuspended = false,
): FsrsDistributions {
  const population = connection.db
    .select({
      state: cards.state,
      stability: cards.stability,
      difficulty: cards.difficulty,
      lastReviewStudyDay: cards.lastReviewStudyDay,
      presetId: decks.presetId,
    })
    .from(cards)
    .innerJoin(decks, and(eq(decks.collectionId, cards.collectionId), eq(decks.id, cards.deckId)))
    .where(
      and(
        scope.activeCardsWhere,
        ne(cards.state, "new"),
        includeSuspended ? undefined : eq(cards.suspended, false),
      ),
    )
    .all();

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
      const row = connection.db
        .select()
        .from(deckPresets)
        .where(
          and(eq(deckPresets.collectionId, scope.collectionId), eq(deckPresets.id, card.presetId)),
        )
        .get();
      if (!row) throw new Error(`Deck Preset "${card.presetId}" not found.`);
      preset = mapDeckPresetRow(row).config;
      presetById.set(card.presetId, preset);
    }
    const probability = computeRetrievability(card, preset, scope.currentStudyDay);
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
