import {
  type BuryKind,
  type Card,
  type CardQueueState,
  type Collection,
  createInitialSchedulingState,
  DEFAULT_DECK_PRESET_CONFIG,
  type Deck,
  type DeckOverrides,
  type DeckPreset,
  type DeckPresetConfig,
  type Note,
  type NoteType,
  type Review,
  type ReviewKind,
  type ReviewRating,
  type ReviewStateBeforeSnapshot,
  type SchedulingState,
  type StudyDay,
} from "@openstudy/domain";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import { getNoteTypeById } from "./collection-queries";
import { computeStudyDay } from "./deck-counts";
import { cards, collections, deckPresets, decks, notes, noteTags, reviews, tags } from "./schema";

export interface CollectionStudySnapshot {
  readonly collection: Collection;
  readonly studyDay: StudyDay;
  readonly presets: readonly DeckPreset[];
  readonly decks: readonly Deck[];
  readonly cards: readonly Card[];
  readonly todayReviews: readonly Pick<
    Review,
    "id" | "cardId" | "studyDay" | "kind" | "cardStateBefore" | "undoneAt" | "stateBefore"
  >[];
}

export interface CardStudyDetail {
  readonly card: Card;
  readonly note: Note;
  readonly noteType: NoteType;
  readonly siblings: readonly Card[];
}

function parseJsonSafe<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function hydrateCardRow(row: typeof cards.$inferSelect): Card {
  const scheduling: SchedulingState = {
    state: row.state as CardQueueState,
    dueAt: row.dueAt,
    dueDay: row.dueDay,
    newPosition: row.newPosition,
    stepIndex: row.stepIndex,
    stability: row.stability,
    difficulty: row.difficulty,
    reps: row.reps,
    lapses: row.lapses,
    scheduledDays: row.scheduledDays,
    lastReviewAt: row.lastReviewAt,
    lastReviewStudyDay: row.lastReviewStudyDay,
    suspended: row.suspended,
    buriedUntilDay: row.buriedUntilDay,
    buryKind: (row.buryKind as BuryKind | null) ?? null,
    filteredDeckId: row.filteredDeckId,
    filteredOrder: row.filteredOrder,
    filteredCramDueAt: row.filteredCramDueAt,
  };

  return {
    id: row.id,
    collectionId: row.collectionId,
    noteId: row.noteId,
    generationKey: row.generationKey,
    deckId: row.deckId,
    scheduling,
    trashedAt: row.trashedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function hydrateReviewRow(row: typeof reviews.$inferSelect): Review {
  const fallbackSnapshot: ReviewStateBeforeSnapshot = {
    scheduling: createInitialSchedulingState(0),
    buriedSiblingIds: [],
    addedLeechTag: false,
  };

  return {
    id: row.id,
    collectionId: row.collectionId,
    cardId: row.cardId,
    attemptId: row.attemptId,
    reviewedAt: row.reviewedAt,
    studyDay: row.studyDay,
    kind: row.kind as ReviewKind,
    rating: (row.rating as ReviewRating | null) ?? null,
    durationMs: row.durationMs,
    cardStateBefore: (row.cardStateBefore as CardQueueState | null) ?? null,
    scheduledDaysBefore: row.scheduledDaysBefore,
    elapsedDays: row.elapsedDays,
    undoneAt: row.undoneAt,
    stateBefore: parseJsonSafe<ReviewStateBeforeSnapshot>(row.stateBeforeJson, fallbackSnapshot),
  };
}

export function loadCollectionStudySnapshot(
  connection: OpenStudyDatabase,
  collectionId: string,
  now: number,
): CollectionStudySnapshot | null {
  const colRow = connection.db
    .select()
    .from(collections)
    .where(eq(collections.id, collectionId))
    .get();
  if (!colRow) {
    return null;
  }

  const collection: Collection = {
    id: colRow.id,
    userId: colRow.userId,
    timezone: colRow.timezone,
    dayRolloverHour: colRow.dayRolloverHour,
    revision: colRow.revision,
    createdAt: colRow.createdAt,
    updatedAt: colRow.updatedAt,
  };

  const studyDay = computeStudyDay(now, collection.timezone, collection.dayRolloverHour);

  const presetRows = connection.db
    .select()
    .from(deckPresets)
    .where(eq(deckPresets.collectionId, collectionId))
    .orderBy(asc(deckPresets.createdAt), asc(deckPresets.name))
    .all();

  const presets: DeckPreset[] = presetRows.map((row) => ({
    id: row.id,
    collectionId: row.collectionId,
    name: row.name,
    isDefault: row.isDefault,
    config: parseJsonSafe<DeckPresetConfig>(row.configJson, DEFAULT_DECK_PRESET_CONFIG),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }));

  const deckRows = connection.db
    .select()
    .from(decks)
    .where(and(eq(decks.collectionId, collectionId), isNull(decks.trashedAt)))
    .all();

  const activeDecks: Deck[] = deckRows.map((row) => ({
    id: row.id,
    collectionId: row.collectionId,
    parentDeckId: row.parentDeckId,
    name: row.name,
    presetId: row.presetId,
    isDefault: row.isDefault,
    overrides: parseJsonSafe<DeckOverrides>(row.overridesJson, {}),
    trashedAt: row.trashedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }));

  const cardRows = connection.db
    .select()
    .from(cards)
    .where(and(eq(cards.collectionId, collectionId), isNull(cards.trashedAt)))
    .all();

  const activeCards = cardRows.map(hydrateCardRow);

  const reviewRows = connection.db
    .select()
    .from(reviews)
    .where(
      and(
        eq(reviews.collectionId, collectionId),
        eq(reviews.studyDay, studyDay),
        isNull(reviews.undoneAt),
      ),
    )
    .all();

  const todayReviews = reviewRows.map(hydrateReviewRow);

  return {
    collection,
    studyDay,
    presets,
    decks: activeDecks,
    cards: activeCards,
    todayReviews,
  };
}

export function loadCardStudyDetail(
  connection: OpenStudyDatabase,
  collectionId: string,
  cardId: string,
): CardStudyDetail | null {
  const cardRow = connection.db
    .select()
    .from(cards)
    .where(and(eq(cards.collectionId, collectionId), eq(cards.id, cardId)))
    .get();
  if (!cardRow) {
    return null;
  }

  const noteRow = connection.db
    .select()
    .from(notes)
    .where(and(eq(notes.collectionId, collectionId), eq(notes.id, cardRow.noteId)))
    .get();
  if (!noteRow) {
    return null;
  }

  const noteType = getNoteTypeById(connection, collectionId, noteRow.noteTypeId);
  if (!noteType) {
    return null;
  }

  const noteTagRows = connection.db
    .select({ name: tags.name })
    .from(noteTags)
    .innerJoin(tags, eq(noteTags.tagId, tags.id))
    .where(and(eq(noteTags.collectionId, collectionId), eq(noteTags.noteId, noteRow.id)))
    .orderBy(asc(tags.nameNormalized))
    .all();

  const siblingRows = connection.db
    .select()
    .from(cards)
    .where(
      and(
        eq(cards.collectionId, collectionId),
        eq(cards.noteId, noteRow.id),
        isNull(cards.trashedAt),
      ),
    )
    .all();

  const note: Note = {
    id: noteRow.id,
    collectionId: noteRow.collectionId,
    noteTypeId: noteRow.noteTypeId,
    fields: parseJsonSafe<Record<string, string>>(noteRow.fieldsJson, {}),
    sortFieldNormalized: noteRow.sortFieldNormalized,
    tags: noteTagRows.map((row) => row.name),
    trashedAt: noteRow.trashedAt,
    createdAt: noteRow.createdAt,
    updatedAt: noteRow.updatedAt,
  };

  return {
    card: hydrateCardRow(cardRow),
    note,
    noteType,
    siblings: siblingRows.map(hydrateCardRow),
  };
}

export function loadCardReviewHistory(
  connection: OpenStudyDatabase,
  collectionId: string,
  cardId: string,
): Review[] {
  const rows = connection.db
    .select()
    .from(reviews)
    .where(and(eq(reviews.collectionId, collectionId), eq(reviews.cardId, cardId)))
    .orderBy(desc(reviews.reviewedAt))
    .all();

  return rows.map(hydrateReviewRow);
}

export function loadReviewById(
  connection: OpenStudyDatabase,
  collectionId: string,
  reviewId: string,
): Review | null {
  const row = connection.db
    .select()
    .from(reviews)
    .where(and(eq(reviews.collectionId, collectionId), eq(reviews.id, reviewId)))
    .get();
  return row ? hydrateReviewRow(row) : null;
}
