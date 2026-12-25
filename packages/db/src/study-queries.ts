import type {
  Card,
  Collection,
  Deck,
  DeckPreset,
  FilteredDeck,
  Note,
  NoteType,
  Review,
  StudyDay,
  StudyUsageBaseline,
} from "@openstudy/domain";
import { summarizeDailyUsageByCard, summarizeDailyUsageByHomeDeck } from "@openstudy/scheduler";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import { getNoteTypeById } from "./collection-queries";
import { computeStudyDay } from "./deck-counts";
import {
  mapCardRow,
  mapCollectionRow,
  mapDeckPresetRow,
  mapDeckRow,
  mapFilteredDeckRow,
  mapReviewRow,
  parseJsonSafe,
} from "./row-mappers";
import {
  cards,
  collections,
  deckPresets,
  decks,
  filteredDecks,
  notes,
  noteTags,
  reviews,
  tags,
} from "./schema";

export interface CollectionStudySnapshot {
  readonly collection: Collection;
  readonly studyDay: StudyDay;
  readonly presets: readonly DeckPreset[];
  readonly decks: readonly Deck[];
  readonly filteredDecks: readonly FilteredDeck[];
  readonly cards: readonly Card[];
  readonly todayReviews: readonly Pick<
    Review,
    | "id"
    | "cardId"
    | "studyDay"
    | "kind"
    | "cardStateBefore"
    | "scheduledDaysBefore"
    | "undoneAt"
    | "stateBefore"
  >[];
}

export interface CardStudyDetail {
  readonly card: Card;
  readonly note: Note;
  readonly noteType: NoteType;
  readonly siblings: readonly Card[];
}

/** Keep only usage counters in the replica, not the underlying Reviews. Caller pins the read. */
export function loadStudyUsageBaseline(
  connection: OpenStudyDatabase,
  collection: Pick<Collection, "id" | "timezone" | "dayRolloverHour">,
  now: number,
): StudyUsageBaseline {
  const studyDay = computeStudyDay(now, collection.timezone, collection.dayRolloverHour);
  const rows = connection.db
    .select({ review: reviews, home: { id: cards.id, deckId: cards.deckId } })
    .from(reviews)
    .innerJoin(
      cards,
      and(eq(cards.id, reviews.cardId), eq(cards.collectionId, reviews.collectionId)),
    )
    .where(
      and(
        eq(reviews.collectionId, collection.id),
        eq(reviews.studyDay, studyDay),
        isNull(reviews.undoneAt),
        isNull(cards.trashedAt),
      ),
    )
    .all();
  const counts = summarizeDailyUsageByCard(
    rows.map(({ review }) => mapReviewRow(review)),
    studyDay,
  );
  return {
    studyDay,
    byCardId: Object.fromEntries(counts),
    byDeckId: Object.fromEntries(
      summarizeDailyUsageByHomeDeck(counts, new Map(rows.map(({ home }) => [home.id, home]))),
    ),
  };
}

export function loadCollectionStudySnapshot(
  connection: OpenStudyDatabase,
  collectionId: string,
  now: number,
  /** Reads the Collection as if on this time zone, for a rating made before it changed. */
  timezone?: string,
): CollectionStudySnapshot | null {
  const colRow = connection.db
    .select()
    .from(collections)
    .where(eq(collections.id, collectionId))
    .get();
  if (!colRow) {
    return null;
  }

  const collection = mapCollectionRow(timezone ? { ...colRow, timezone } : colRow);
  const studyDay = computeStudyDay(now, collection.timezone, collection.dayRolloverHour);

  const presetRows = connection.db
    .select()
    .from(deckPresets)
    .where(eq(deckPresets.collectionId, collectionId))
    .orderBy(asc(deckPresets.createdAt), asc(deckPresets.name))
    .all();

  const presets = presetRows.map(mapDeckPresetRow);

  const deckRows = connection.db
    .select()
    .from(decks)
    .where(and(eq(decks.collectionId, collectionId), isNull(decks.trashedAt)))
    .all();

  const activeDecks = deckRows.map(mapDeckRow);

  const fdRows = connection.db
    .select()
    .from(filteredDecks)
    .where(eq(filteredDecks.collectionId, collectionId))
    .orderBy(asc(filteredDecks.createdAt), asc(filteredDecks.name))
    .all();

  const activeFilteredDecks = fdRows.map(mapFilteredDeckRow);

  const cardRows = connection.db
    .select()
    .from(cards)
    .where(and(eq(cards.collectionId, collectionId), isNull(cards.trashedAt)))
    .all();

  const activeCards = cardRows.map(mapCardRow);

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

  const todayReviews = reviewRows.map(mapReviewRow);

  return {
    collection,
    studyDay,
    presets,
    decks: activeDecks,
    filteredDecks: activeFilteredDecks,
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
    card: mapCardRow(cardRow),
    note,
    noteType,
    siblings: siblingRows.map(mapCardRow),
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

  return rows.map(mapReviewRow);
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
  return row ? mapReviewRow(row) : null;
}
