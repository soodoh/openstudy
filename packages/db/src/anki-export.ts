import type {
  AnkiExportCollection,
  AnkiExportReview,
  AnkiNoteTypeBinding,
} from "@openstudy/anki-interop";
import { and, asc, eq, isNotNull, isNull, or } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import { hydrateNoteTypesForCollection } from "./collection-queries";
import { listMediaAssets } from "./media-queries";
import {
  mapCardRow,
  mapDeckPresetRow,
  mapDeckRow,
  mapFilteredDeckRow,
  mapReviewRow,
  parseJsonSafe,
} from "./row-mappers";
import {
  ankiNoteProvenance,
  ankiNoteTypeProvenance,
  ankiReviewProvenance,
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

export function loadAnkiReviewOrigins(
  { db }: OpenStudyDatabase,
  collectionId: string,
  activeOnly: boolean,
): { review: AnkiExportReview; cardId: string | null; noteId: string | null }[] {
  return db
    .select({ row: reviews, noteId: cards.noteId, ankiSource: ankiReviewProvenance.eventEvidence })
    .from(reviews)
    .leftJoin(
      cards,
      and(eq(cards.collectionId, reviews.collectionId), eq(cards.id, reviews.cardId)),
    )
    .leftJoin(
      ankiReviewProvenance,
      and(
        eq(ankiReviewProvenance.collectionId, reviews.collectionId),
        eq(ankiReviewProvenance.reviewId, reviews.id),
        isNotNull(ankiReviewProvenance.eventEvidence),
      ),
    )
    .where(
      and(
        eq(reviews.collectionId, collectionId),
        activeOnly
          ? and(isNotNull(cards.id), isNull(cards.trashedAt), isNull(reviews.undoneAt))
          : or(isNotNull(cards.id), isNotNull(reviews.detachedCardId)),
      ),
    )
    .all()
    .map(({ row, noteId, ankiSource }) => ({
      review: { ...mapReviewRow(row), nativeTransition: row.nativeTransition, ankiSource },
      cardId: row.cardId ?? row.detachedCardId,
      noteId: noteId ?? row.detachedNoteId,
    }));
}

export function getAnkiExportCollection(
  connection: OpenStudyDatabase,
  collectionId: string,
  timestampMs: number,
  includeScheduling: boolean,
): AnkiExportCollection | null {
  const { db } = connection;
  return connection.sqlite.transaction(() => {
    const collection = db
      .select({ rolloverHour: collections.dayRolloverHour, timezone: collections.timezone })
      .from(collections)
      .where(eq(collections.id, collectionId))
      .get();
    if (!collection) return null;
    const namesByNote = new Map<string, string[]>();
    for (const { noteId, name } of db
      .select({ noteId: noteTags.noteId, name: tags.name })
      .from(noteTags)
      .innerJoin(tags, eq(noteTags.tagId, tags.id))
      .where(eq(noteTags.collectionId, collectionId))
      .orderBy(asc(tags.nameNormalized))
      .all()) {
      const names = namesByNote.get(noteId);
      if (names) names.push(name);
      else namesByNote.set(noteId, [name]);
    }
    return {
      timestampMs,
      ...collection,
      reviews: includeScheduling
        ? loadAnkiReviewOrigins(connection, collectionId, true).map(({ review }) => review)
        : [],
      decks: db
        .select()
        .from(decks)
        .where(and(eq(decks.collectionId, collectionId), isNull(decks.trashedAt)))
        .all()
        .map(mapDeckRow),
      presets: db
        .select()
        .from(deckPresets)
        .where(eq(deckPresets.collectionId, collectionId))
        .all()
        .map(mapDeckPresetRow),
      filteredDecks: db
        .select()
        .from(filteredDecks)
        .where(eq(filteredDecks.collectionId, collectionId))
        .all()
        .map(mapFilteredDeckRow),
      noteTypes: hydrateNoteTypesForCollection(connection, collectionId),
      notes: db
        .select()
        .from(notes)
        .where(and(eq(notes.collectionId, collectionId), isNull(notes.trashedAt)))
        .all()
        .map(({ fieldsJson, ...note }) => ({
          ...note,
          fields: parseJsonSafe<Record<string, string>>(fieldsJson, {}),
          tags: namesByNote.get(note.id) ?? [],
        })),
      cards: db
        .select()
        .from(cards)
        .where(and(eq(cards.collectionId, collectionId), isNull(cards.trashedAt)))
        .all()
        .map(mapCardRow),
      noteTypeBindings: new Map(
        db
          .select({
            noteTypeId: ankiNoteTypeProvenance.noteTypeId,
            schemaJson: ankiNoteTypeProvenance.schemaJson,
          })
          .from(ankiNoteTypeProvenance)
          .where(eq(ankiNoteTypeProvenance.collectionId, collectionId))
          .all()
          .map(({ noteTypeId, schemaJson }) => [
            noteTypeId,
            parseJsonSafe<AnkiNoteTypeBinding>(schemaJson, { fields: [], templates: [] }),
          ]),
      ),
      originalNoteGuids: new Map(
        db
          .select({ noteId: ankiNoteProvenance.noteId, guid: ankiNoteProvenance.guid })
          .from(ankiNoteProvenance)
          .where(eq(ankiNoteProvenance.collectionId, collectionId))
          .all()
          .map(({ noteId, guid }) => [noteId, guid]),
      ),
      mediaAssets: listMediaAssets(connection, collectionId),
    };
  })();
}
