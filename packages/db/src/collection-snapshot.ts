import { COLLECTION_SNAPSHOT_VERSION, type CollectionSnapshot } from "@openstudy/domain";
import { and, asc, eq } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import { hydrateNoteTypesForCollection } from "./collection-queries";
import {
  mapCardRow,
  mapCollectionRow,
  mapDeckPresetRow,
  mapDeckRow,
  mapFilteredDeckRow,
  mapMediaAssetRow,
  mapNoteRow,
} from "./row-mappers";
import {
  cards,
  collections,
  deckPresets,
  decks,
  filteredDecks,
  mediaAssets,
  notes,
  noteTags,
  tags,
} from "./schema";

export function readCollectionSnapshot(
  connection: OpenStudyDatabase,
  scope: {
    readonly userId: string;
    readonly collectionId: string;
    readonly instanceOrigin: string;
  },
): CollectionSnapshot | null {
  const { db, sqlite } = connection;
  const { collectionId, userId, instanceOrigin } = scope;
  // One SQLite read transaction pins all rows to the revision read here, even with other writers.
  return sqlite.transaction((): CollectionSnapshot | null => {
    const row = db
      .select()
      .from(collections)
      .where(and(eq(collections.id, collectionId), eq(collections.userId, userId)))
      .get();
    if (!row) return null;

    const tagsByNote = new Map<string, string[]>();
    const links = db
      .select({ noteId: noteTags.noteId, name: tags.name })
      .from(noteTags)
      .innerJoin(tags, eq(noteTags.tagId, tags.id))
      .where(eq(noteTags.collectionId, collectionId))
      .orderBy(asc(tags.nameNormalized))
      .all();
    for (const { noteId, name } of links) {
      const names = tagsByNote.get(noteId);
      if (names) names.push(name);
      else tagsByNote.set(noteId, [name]);
    }

    return {
      version: COLLECTION_SNAPSHOT_VERSION,
      instanceOrigin,
      cursor: { collectionId, revision: row.revision },
      collection: mapCollectionRow(row),
      decks: db
        .select()
        .from(decks)
        .where(eq(decks.collectionId, collectionId))
        .all()
        .map(mapDeckRow),
      deckPresets: db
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
        .where(eq(notes.collectionId, collectionId))
        .all()
        .map((note) => mapNoteRow(note, tagsByNote.get(note.id) ?? [])),
      cards: db
        .select()
        .from(cards)
        .where(eq(cards.collectionId, collectionId))
        .all()
        .map(mapCardRow),
      tags: db.select().from(tags).where(eq(tags.collectionId, collectionId)).all(),
      mediaAssets: db
        .select()
        .from(mediaAssets)
        .where(eq(mediaAssets.collectionId, collectionId))
        .all()
        .map(mapMediaAssetRow),
    };
  })();
}
