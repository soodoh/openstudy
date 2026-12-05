import {
  type DeckPresetConfig,
  type RescheduleMode,
  resolveDeckPath,
  type StudyDay,
} from "@openstudy/domain";
import {
  type BulkReschedulePlan,
  planBulkReschedule,
  type RescheduleReviewHistoryEntry,
} from "@openstudy/scheduler";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import {
  mapCardRow,
  mapCollectionRow,
  mapDeckPresetRow,
  mapDeckRow,
  mapReviewRow,
} from "./row-mappers";
import { cards, collections, deckPresets, decks, notes, reviews } from "./schema";

const MAX_PREVIEW_SAMPLE_CHANGES = 25;

export interface DeckPresetRescheduleSampleChange {
  readonly cardId: string;
  readonly homeDeckId: string;
  readonly deckPath: string;
  readonly notePreview: string;
  readonly oldDueDay: StudyDay | null;
  readonly newDueDay: StudyDay | null;
  readonly shiftDays: number | null;
  readonly oldIntervalDays: number | null;
  readonly newIntervalDays: number | null;
}

export interface DeckPresetReschedulePreview {
  readonly presetId: string;
  readonly mode: RescheduleMode;
  readonly studyDay: StudyDay;
  readonly totalEvaluatedCount: number;
  readonly affectedCount: number;
  readonly movedEarlierCount: number;
  readonly movedLaterCount: number;
  readonly becameDueTodayOrOverdueCount: number;
  readonly unchangedDueDateCount: number;
  readonly averageShiftDays: number;
  readonly sampleChanges: readonly DeckPresetRescheduleSampleChange[];
}

export interface PreviewDeckPresetRescheduleInput {
  readonly presetId: string;
  readonly mode: RescheduleMode;
  readonly now?: number;
  readonly configOverride?: DeckPresetConfig;
}

export function computeBulkReschedulePlanForCollection(
  connection: OpenStudyDatabase,
  collectionId: string,
  input: PreviewDeckPresetRescheduleInput,
): {
  readonly plan: BulkReschedulePlan;
  readonly decksById: ReadonlyMap<
    string,
    { readonly id: string; readonly name: string; readonly parentDeckId: string | null }
  >;
  readonly cardNoteIds: ReadonlyMap<string, string>;
} | null {
  const colRow = connection.db
    .select()
    .from(collections)
    .where(eq(collections.id, collectionId))
    .get();
  if (!colRow) {
    return null;
  }

  const collection = mapCollectionRow(colRow);
  const presetRows = connection.db
    .select()
    .from(deckPresets)
    .where(eq(deckPresets.collectionId, collectionId))
    .all();
  const presets = presetRows.map(mapDeckPresetRow);
  if (!presets.some((preset) => preset.id === input.presetId)) {
    return null;
  }

  const deckRows = connection.db
    .select()
    .from(decks)
    .where(and(eq(decks.collectionId, collectionId), isNull(decks.trashedAt)))
    .all();
  const activeDecks = deckRows.map(mapDeckRow);

  const cardRows = connection.db
    .select()
    .from(cards)
    .where(and(eq(cards.collectionId, collectionId), isNull(cards.trashedAt)))
    .all();
  const activeCards = cardRows.map(mapCardRow);

  const targetDeckIds = new Set(
    activeDecks.filter((deck) => deck.presetId === input.presetId).map((deck) => deck.id),
  );

  let reviewsByCardId: Map<string, RescheduleReviewHistoryEntry[]> | undefined;
  if (input.mode === "replay_history" && targetDeckIds.size > 0) {
    const targetCardIds = activeCards
      .filter(
        (card) =>
          targetDeckIds.has(card.deckId) &&
          !card.scheduling.suspended &&
          card.scheduling.filteredDeckId === null &&
          card.scheduling.state !== "new",
      )
      .map((card) => card.id);

    reviewsByCardId = new Map();
    if (targetCardIds.length > 0) {
      const reviewRows = connection.db
        .select()
        .from(reviews)
        .where(
          and(
            eq(reviews.collectionId, collectionId),
            inArray(reviews.cardId, targetCardIds),
            isNull(reviews.undoneAt),
          ),
        )
        .orderBy(asc(reviews.reviewedAt), asc(reviews.id))
        .all();

      for (const row of reviewRows) {
        const mapped = mapReviewRow(row);
        if (mapped.cardId === null) {
          continue;
        }
        const list = reviewsByCardId.get(mapped.cardId);
        const entry = { ...mapped, imported: row.stateBeforeJson === null };
        if (list) {
          list.push(entry);
        } else {
          reviewsByCardId.set(mapped.cardId, [entry]);
        }
      }
    }
  }

  const now = input.now ?? Date.now();
  const plan = planBulkReschedule({
    presetId: input.presetId,
    mode: input.mode,
    decks: activeDecks,
    presets,
    cards: activeCards,
    reviewsByCardId,
    configOverride: input.configOverride,
    now,
    studyDayContext: {
      timezone: collection.timezone,
      dayRolloverHour: collection.dayRolloverHour,
    },
  });

  const decksById = new Map(
    activeDecks.map((deck) => [
      deck.id,
      { id: deck.id, name: deck.name, parentDeckId: deck.parentDeckId },
    ]),
  );
  const cardNoteIds = new Map(activeCards.map((card) => [card.id, card.noteId]));

  return { plan, decksById, cardNoteIds };
}

export function previewDeckPresetReschedule(
  connection: OpenStudyDatabase,
  collectionId: string,
  input: PreviewDeckPresetRescheduleInput,
): DeckPresetReschedulePreview | null {
  const computed = computeBulkReschedulePlanForCollection(connection, collectionId, input);
  if (!computed) {
    return null;
  }

  const { plan, decksById, cardNoteIds } = computed;
  const sampleSlice = plan.changes.slice(0, MAX_PREVIEW_SAMPLE_CHANGES);
  const sampleNoteIds = [
    ...new Set(
      sampleSlice
        .map((change) => cardNoteIds.get(change.cardId))
        .filter((noteId): noteId is string => noteId !== undefined),
    ),
  ];

  const notePreviewById = new Map<string, string>();
  if (sampleNoteIds.length > 0) {
    const noteRows = connection.db
      .select({ id: notes.id, sortFieldNormalized: notes.sortFieldNormalized })
      .from(notes)
      .where(and(eq(notes.collectionId, collectionId), inArray(notes.id, sampleNoteIds)))
      .all();
    for (const row of noteRows) {
      notePreviewById.set(row.id, row.sortFieldNormalized);
    }
  }

  const sampleChanges: DeckPresetRescheduleSampleChange[] = sampleSlice.map((change) => {
    const noteId = cardNoteIds.get(change.cardId);
    const deckPath =
      resolveDeckPath(change.homeDeckId, decksById) ??
      decksById.get(change.homeDeckId)?.name ??
      "Default";
    return {
      cardId: change.cardId,
      homeDeckId: change.homeDeckId,
      deckPath,
      notePreview: (noteId ? notePreviewById.get(noteId) : undefined) || change.cardId,
      oldDueDay: change.oldDueDay,
      newDueDay: change.newDueDay,
      shiftDays: change.shiftDays,
      oldIntervalDays: change.oldIntervalDays,
      newIntervalDays: change.newIntervalDays,
    };
  });

  return {
    presetId: plan.presetId,
    mode: plan.mode,
    studyDay: plan.studyDay,
    totalEvaluatedCount: plan.totalEvaluatedCount,
    affectedCount: plan.affectedCount,
    movedEarlierCount: plan.movedEarlierCount,
    movedLaterCount: plan.movedLaterCount,
    becameDueTodayOrOverdueCount: plan.becameDueTodayOrOverdueCount,
    unchangedDueDateCount: plan.unchangedDueDateCount,
    averageShiftDays: plan.averageShiftDays,
    sampleChanges,
  };
}
