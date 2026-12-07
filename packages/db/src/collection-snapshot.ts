import { COLLECTION_SNAPSHOT_VERSION, type CollectionSnapshot } from "@openstudy/domain";
import { and, eq } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import { hydrateNoteTypesForCollection } from "./collection-queries";
import { loadCollectionTagNamesByNoteId } from "./note-tag-queries";
import { readSyncEpoch } from "./replica-epoch";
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
  tags,
} from "./schema";

import { queryTodayStatsBaseline } from "./stats/today-stats-baseline";
import { loadStudyUsageBaseline } from "./study-queries";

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

    const tagsByNoteId = loadCollectionTagNamesByNoteId(connection, collectionId);
    const now = Date.now();

    return {
      version: COLLECTION_SNAPSHOT_VERSION,
      instanceOrigin,
      cursor: {
        collectionId,
        revision: row.revision,
        syncEpoch: readSyncEpoch(connection, collectionId),
      },
      collection: mapCollectionRow(row),
      studyUsage: loadStudyUsageBaseline(connection, row, now),
      todayStats: queryTodayStatsBaseline(connection, collectionId, now) ?? undefined,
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
        .map((note) => mapNoteRow(note, tagsByNoteId.get(note.id) ?? [])),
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
