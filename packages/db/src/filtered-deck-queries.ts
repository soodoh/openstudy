import {
  type Card,
  DEFAULT_DECK_PRESET_CONFIG,
  type DeckPresetConfig,
  type FilteredDeck,
  type FilteredDeckFilter,
  type SearchDiagnostic,
} from "@openstudy/domain";
import {
  buildFilteredDeckQueue,
  type DeckStudyCounts,
  isCardBuried,
  resolveEffectiveDeckConfig,
  sortFilteredDeckCandidates,
} from "@openstudy/scheduler";
import { and, asc, eq, isNull } from "drizzle-orm";
import { evaluateCollectionSearchCardIds } from "./browser-queries";
import type { OpenStudyDatabase } from "./client";
import { computeStudyDay } from "./deck-counts";
import {
  mapCardRow,
  mapCollectionRow,
  mapDeckPresetRow,
  mapDeckRow,
  mapFilteredDeckRow,
} from "./row-mappers";
import { cards, collections, deckPresets, decks, filteredDecks } from "./schema";

export interface FilteredDeckSummary extends FilteredDeck {
  readonly counts: DeckStudyCounts;
  readonly totalCards: number;
  readonly waitingLearningCount: number;
  readonly nextWaitingLearningDueAt: number | null;
}

export interface FilteredDeckFilterMatchPreview {
  readonly search: string;
  readonly valid: boolean;
  readonly diagnostics: readonly SearchDiagnostic[];
  readonly rawMatchedCount: number;
  readonly eligibleCount: number;
  readonly selectedCount: number;
}

export interface FilteredDeckMatchPreview {
  readonly valid: boolean;
  readonly filters: readonly FilteredDeckFilterMatchPreview[];
  readonly totalSelectedCount: number;
}

export interface SelectFilteredDeckCardsOptions {
  readonly filters: readonly FilteredDeckFilter[];
  /**
   * When rebuilding or editing an existing Filtered Deck, pass its ID so Cards already in
   * THAT Filtered Deck remain eligible (while Cards in OTHER Filtered Decks stay excluded).
   */
  readonly excludeFilteredDeckId?: string | null;
  readonly randomSeed: string;
  readonly now: number;
}

export interface SelectedFilteredDeckCardsResult {
  readonly valid: boolean;
  readonly filters: readonly FilteredDeckFilterMatchPreview[];
  readonly selectedCardIds: readonly string[];
}

/**
 * Shared build/preview evaluator powered by the EXACT same `evaluateCollectionSearchCardIds`
 * seam as the Browser, applying Filtered Deck exclusions (suspended, currently buried,
 * trashed/Orphaned Cards, and Cards already pulled into another Filtered Deck), per-filter
 * sort orders, per-filter limits, and cross-filter deduplication.
 */
export function selectFilteredDeckCardsForBuild(
  connection: OpenStudyDatabase,
  collectionId: string,
  options: SelectFilteredDeckCardsOptions,
): SelectedFilteredDeckCardsResult {
  const colRow = connection.db
    .select()
    .from(collections)
    .where(eq(collections.id, collectionId))
    .get();
  if (!colRow) {
    return { valid: true, filters: [], selectedCardIds: [] };
  }

  const collection = mapCollectionRow(colRow);
  const currentStudyDay = computeStudyDay(
    options.now,
    collection.timezone,
    collection.dayRolloverHour,
  );

  const presetRows = connection.db
    .select()
    .from(deckPresets)
    .where(eq(deckPresets.collectionId, collectionId))
    .all();
  const presets = presetRows.map(mapDeckPresetRow);
  const presetsById = new Map(presets.map((p) => [p.id, p]));
  const fallbackPreset: DeckPresetConfig =
    presets.find((p) => p.isDefault)?.config ?? presets[0]?.config ?? DEFAULT_DECK_PRESET_CONFIG;

  const deckRows = connection.db
    .select()
    .from(decks)
    .where(and(eq(decks.collectionId, collectionId), isNull(decks.trashedAt)))
    .all();
  const activeDecks = deckRows.map(mapDeckRow);
  const decksById = new Map(activeDecks.map((d) => [d.id, d]));

  const effectivePresetByDeckId = new Map<string, DeckPresetConfig>();
  for (const deck of activeDecks) {
    const resolved = resolveEffectiveDeckConfig(deck.id, decksById, presetsById, currentStudyDay);
    effectivePresetByDeckId.set(deck.id, resolved.preset);
  }

  const cardRows = connection.db
    .select()
    .from(cards)
    .where(and(eq(cards.collectionId, collectionId), isNull(cards.trashedAt)))
    .all();
  const cardsById = new Map<string, Card>();
  for (const row of cardRows) {
    cardsById.set(row.id, mapCardRow(row));
  }

  const alreadySelected = new Set<string>();
  const selectedCardIds: string[] = [];
  const filterPreviews: FilteredDeckFilterMatchPreview[] = [];
  let allValid = true;

  for (let i = 0; i < options.filters.length; i += 1) {
    const filter = options.filters[i];
    if (!filter) {
      continue;
    }

    const searchResult = evaluateCollectionSearchCardIds(
      connection,
      collectionId,
      filter.search,
      options.now,
    );

    if (!searchResult.valid) {
      allValid = false;
      filterPreviews.push({
        search: filter.search,
        valid: false,
        diagnostics: searchResult.diagnostics,
        rawMatchedCount: 0,
        eligibleCount: 0,
        selectedCount: 0,
      });
      continue;
    }

    const eligibleCards: Card[] = [];
    for (const cardId of searchResult.cardIds) {
      const card = cardsById.get(cardId);
      if (!card || card.trashedAt !== null || !decksById.has(card.deckId)) {
        continue;
      }
      const sched = card.scheduling;
      if (sched.suspended) {
        continue;
      }
      if (isCardBuried(sched, currentStudyDay)) {
        continue;
      }
      if (
        sched.filteredDeckId !== null &&
        sched.filteredDeckId !== (options.excludeFilteredDeckId ?? null)
      ) {
        continue;
      }
      if (alreadySelected.has(card.id)) {
        continue;
      }
      eligibleCards.push(card);
    }

    const sorted = sortFilteredDeckCandidates(eligibleCards, filter.order, {
      currentStudyDay,
      presetByDeckId: effectivePresetByDeckId,
      fallbackPreset,
      randomSeed: `${options.randomSeed}:${i}`,
    });

    const capped = sorted.slice(0, Math.max(0, filter.limit));
    for (const card of capped) {
      alreadySelected.add(card.id);
      selectedCardIds.push(card.id);
    }

    filterPreviews.push({
      search: filter.search,
      valid: true,
      diagnostics: [],
      rawMatchedCount: searchResult.cardIds.length,
      eligibleCount: eligibleCards.length,
      selectedCount: capped.length,
    });
  }

  return {
    valid: allValid,
    filters: filterPreviews,
    selectedCardIds,
  };
}

export function previewFilteredDeckMatch(
  connection: OpenStudyDatabase,
  collectionId: string,
  options: {
    readonly filters: readonly FilteredDeckFilter[];
    readonly excludeFilteredDeckId?: string | null;
    readonly now?: number;
  },
): FilteredDeckMatchPreview {
  const now = options.now ?? Date.now();
  const result = selectFilteredDeckCardsForBuild(connection, collectionId, {
    filters: options.filters,
    excludeFilteredDeckId: options.excludeFilteredDeckId ?? null,
    randomSeed: options.excludeFilteredDeckId ?? "preview",
    now,
  });
  return {
    valid: result.valid,
    filters: result.filters,
    totalSelectedCount: result.selectedCardIds.length,
  };
}

export function listFilteredDeckSummaries(
  connection: OpenStudyDatabase,
  collectionId: string,
  now = Date.now(),
): FilteredDeckSummary[] {
  const colRow = connection.db
    .select()
    .from(collections)
    .where(eq(collections.id, collectionId))
    .get();
  if (!colRow) {
    return [];
  }
  const collection = mapCollectionRow(colRow);
  const studyDayContext = {
    timezone: collection.timezone,
    dayRolloverHour: collection.dayRolloverHour,
  };

  const fdRows = connection.db
    .select()
    .from(filteredDecks)
    .where(eq(filteredDecks.collectionId, collectionId))
    .orderBy(asc(filteredDecks.createdAt), asc(filteredDecks.name))
    .all();

  if (fdRows.length === 0) {
    return [];
  }

  const deckRows = connection.db
    .select({ id: decks.id })
    .from(decks)
    .where(and(eq(decks.collectionId, collectionId), isNull(decks.trashedAt)))
    .all();
  const activeDeckIds = new Set(deckRows.map((d) => d.id));

  const cardRows = connection.db
    .select()
    .from(cards)
    .where(and(eq(cards.collectionId, collectionId), isNull(cards.trashedAt)))
    .all();
  const activeCards = cardRows.map(mapCardRow);

  const presetRows = connection.db
    .select()
    .from(deckPresets)
    .where(eq(deckPresets.collectionId, collectionId))
    .all();
  const defaultPreset =
    presetRows.map(mapDeckPresetRow).find((p) => p.isDefault)?.config ?? DEFAULT_DECK_PRESET_CONFIG;

  return fdRows.map((row) => {
    const fd = mapFilteredDeckRow(row);
    const queue = buildFilteredDeckQueue({
      filteredDeck: fd,
      cards: activeCards,
      activeDeckIds,
      now,
      studyDayContext,
      learnAheadMinutes: defaultPreset.learnAheadMinutes,
    });
    return {
      ...fd,
      counts: queue.counts,
      totalCards: queue.totalCardsInFilteredDeck,
      waitingLearningCount: queue.waitingLearningCardIds.length,
      nextWaitingLearningDueAt: queue.nextWaitingLearningDueAt,
    };
  });
}
