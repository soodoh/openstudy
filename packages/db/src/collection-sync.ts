import {
  COLLECTION_PULL_VERSION,
  type CollectionCursor,
  type CollectionPull,
  LEGACY_COLLECTION_PULL_VERSION,
  type ReplicaRows,
} from "@openstudy/domain";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import { loadCollectionTagNamesByNoteId } from "./note-tag-queries";
import { readSyncEpoch } from "./replica-epoch";
import { readReplicaHistory } from "./replica-history";
import {
  mapCardRow,
  mapCollectionRow,
  mapDeckPresetRow,
  mapDeckRow,
  mapMediaAssetRow,
  mapNoteRow,
} from "./row-mappers";
import { cards, collections, deckPresets, decks, mediaAssets, notes, tags } from "./schema";

import { queryTodayStatsBaseline } from "./stats/today-stats-baseline";
import { loadStudyUsageBaseline } from "./study-queries";

/** Row kinds a version-1 pull cannot carry. */
const versionTwoKinds = ["deckIds", "deckPresetIds", "mediaAssetIds"] as const;

const reseed = { kind: "reseed-required" } as const;

/** Record a gap in the receipt stream inside the transaction performing the untracked write. */
export function advanceCollectionWithoutReplicaDelta(
  connection: OpenStudyDatabase,
  collectionId: string,
  now: number,
): void {
  connection.db
    .update(collections)
    .set({ revision: sql`${collections.revision} + 1`, updatedAt: now })
    .where(eq(collections.id, collectionId))
    .run();
}

function replicaRows<T extends { readonly id: string }>(
  changedIds: readonly string[],
  upserts: readonly T[],
): ReplicaRows<T> {
  const present = new Set(upserts.map(({ id }) => id));
  return { upserts, deletedIds: changedIds.filter((id) => !present.has(id)) };
}

/**
 * Resolve all touched IDs to their canonical values at one pinned SQLite checkpoint.
 * `version` is the pull format the browser can apply (`COLLECTION_PULL_VERSION`).
 */
export function pullCollectionChanges(
  connection: OpenStudyDatabase,
  userId: string,
  from: CollectionCursor,
  version: number = LEGACY_COLLECTION_PULL_VERSION,
): CollectionPull | null {
  const { db, sqlite } = connection;
  const { collectionId, revision } = from;
  return sqlite.transaction((): CollectionPull | null => {
    const collection = db
      .select()
      .from(collections)
      .where(and(eq(collections.id, collectionId), eq(collections.userId, userId)))
      .get();
    if (!collection) return null;
    if (from.syncEpoch !== readSyncEpoch(connection, collectionId)) return reseed;
    const history = readReplicaHistory(connection, collectionId, revision, collection.revision);
    if (!history) return reseed;
    const { touched } = history;
    if (
      version < COLLECTION_PULL_VERSION &&
      (touched.collection || versionTwoKinds.some((kind) => touched[kind].length))
    )
      return reseed;
    const noteRows = touched.noteIds.length
      ? db
          .select()
          .from(notes)
          .where(and(eq(notes.collectionId, collectionId), inArray(notes.id, [...touched.noteIds])))
          .all()
      : [];
    const cardRows = touched.cardIds.length
      ? db
          .select()
          .from(cards)
          .where(and(eq(cards.collectionId, collectionId), inArray(cards.id, [...touched.cardIds])))
          .all()
      : [];
    const tagRows = touched.tagIds.length
      ? db
          .select()
          .from(tags)
          .where(and(eq(tags.collectionId, collectionId), inArray(tags.id, [...touched.tagIds])))
          .all()
      : [];
    const deckRows = touched.deckIds.length
      ? db
          .select()
          .from(decks)
          .where(and(eq(decks.collectionId, collectionId), inArray(decks.id, [...touched.deckIds])))
          .all()
      : [];
    const presetRows = touched.deckPresetIds.length
      ? db
          .select()
          .from(deckPresets)
          .where(
            and(
              eq(deckPresets.collectionId, collectionId),
              inArray(deckPresets.id, [...touched.deckPresetIds]),
            ),
          )
          .all()
      : [];
    const mediaRows = touched.mediaAssetIds.length
      ? db
          .select()
          .from(mediaAssets)
          .where(
            and(
              eq(mediaAssets.collectionId, collectionId),
              inArray(mediaAssets.id, [...touched.mediaAssetIds]),
            ),
          )
          .all()
      : [];
    const tagsByNote = loadCollectionTagNamesByNoteId(
      connection,
      collectionId,
      noteRows.map(({ id }) => id),
    );
    const now = Date.now();
    return {
      kind: "changes",
      from,
      cursor: { ...from, revision: collection.revision },
      updatedAt: collection.updatedAt,
      studyUsage: loadStudyUsageBaseline(connection, collection, now),
      todayStats: queryTodayStatsBaseline(connection, collectionId, now) ?? undefined,
      collection: mapCollectionRow(collection),
      notes: replicaRows(
        touched.noteIds,
        noteRows.map((row) => mapNoteRow(row, tagsByNote.get(row.id) ?? [])),
      ),
      cards: replicaRows(touched.cardIds, cardRows.map(mapCardRow)),
      tags: replicaRows(touched.tagIds, tagRows),
      decks: replicaRows(touched.deckIds, deckRows.map(mapDeckRow)),
      deckPresets: replicaRows(touched.deckPresetIds, presetRows.map(mapDeckPresetRow)),
      mediaAssets: replicaRows(touched.mediaAssetIds, mediaRows.map(mapMediaAssetRow)),
    };
  })();
}
