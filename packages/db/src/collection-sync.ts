import {
  COLLECTION_PULL_VERSION,
  type CollectionCursor,
  type CollectionPull,
  LEGACY_COLLECTION_PULL_VERSION,
  type ReplicaRows,
} from "@openstudy/domain";
import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import { loadCollectionTagNamesByNoteId } from "./note-tag-queries";
import { readSyncEpoch } from "./replica-epoch";
import {
  mapCardRow,
  mapCollectionRow,
  mapDeckPresetRow,
  mapDeckRow,
  mapMediaAssetRow,
  mapNoteRow,
  parseJsonSafe,
} from "./row-mappers";
import {
  cards,
  collections,
  commandReceipts,
  deckPresets,
  decks,
  mediaAssets,
  notes,
  tags,
} from "./schema";

import { queryTodayStatsBaseline } from "./stats/today-stats-baseline";
import { loadStudyUsageBaseline } from "./study-queries";

interface NoteReplicaEdit {
  readonly id: string;
  readonly fields: readonly string[];
  readonly tagKeys: readonly string[];
  readonly noteTypeChanged?: boolean;
  readonly tagsOnly?: boolean;
}

/** Exact rows a command changed, stored with its receipt and replayed by pulls and history checks. */
export interface ReplicaChangeIds {
  readonly noteIds: readonly string[];
  readonly cardIds: readonly string[];
  readonly tagIds: readonly string[];
  readonly deckIds: readonly string[];
  readonly deckPresetIds: readonly string[];
  readonly mediaAssetIds: readonly string[];
  /** The Collection row itself (preferences) changed. */
  readonly collection: boolean;
  /** Field or membership transitions and explicit resolutions, not implicit convergence. */
  readonly noteEdits?: readonly NoteReplicaEdit[];
}

/** What a handler records; omitted kinds are unchanged. Record `{}` for a tracked no-op. */
export type ReplicaChanges = Partial<ReplicaChangeIds>;

const rowKinds = [
  "noteIds",
  "cardIds",
  "tagIds",
  "deckIds",
  "deckPresetIds",
  "mediaAssetIds",
] as const;
/** Row kinds a version-1 pull cannot carry. */
const versionTwoKinds = ["deckIds", "deckPresetIds", "mediaAssetIds"] as const;

const noChanges: ReplicaChangeIds = {
  noteIds: [],
  cardIds: [],
  tagIds: [],
  deckIds: [],
  deckPresetIds: [],
  mediaAssetIds: [],
  collection: false,
};

export function normalizeReplicaChanges(changes: ReplicaChanges): ReplicaChangeIds {
  return { ...noChanges, ...changes };
}

const maxRevisions = 500;
const maxChangedRows = 2000;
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

function isIdList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((id) => typeof id === "string");
}

function isNoteReplicaEdit(edit: unknown): edit is NoteReplicaEdit {
  if (typeof edit !== "object" || edit === null) return false;
  const value = edit as Partial<NoteReplicaEdit>;
  return (
    typeof value.id === "string" &&
    isIdList(value.fields) &&
    isIdList(value.tagKeys) &&
    (value.noteTypeChanged === undefined || typeof value.noteTypeChanged === "boolean") &&
    (value.tagsOnly === undefined || typeof value.tagsOnly === "boolean")
  );
}

/** Receipts written before a row kind existed omit it; it was unchanged. */
function parseReplicaChanges(json: string | null): ReplicaChangeIds | null {
  const value = parseJsonSafe<Record<string, unknown> | null>(json, null);
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const ids = value as Partial<Record<keyof ReplicaChangeIds, unknown>>;
  if (
    !isIdList(ids.noteIds) ||
    !isIdList(ids.cardIds) ||
    !isIdList(ids.tagIds) ||
    rowKinds.some((kind) => ids[kind] !== undefined && !isIdList(ids[kind])) ||
    (ids.collection !== undefined && typeof ids.collection !== "boolean") ||
    (ids.noteEdits !== undefined &&
      (!Array.isArray(ids.noteEdits) || !ids.noteEdits.every(isNoteReplicaEdit)))
  )
    return null;
  return normalizeReplicaChanges(value as ReplicaChanges);
}

export interface ReplicaHistoryChange extends ReplicaChangeIds {
  readonly operationId: string;
  readonly commandType: string;
}

interface ReplicaHistory {
  readonly changes: readonly ReplicaHistoryChange[];
  readonly touched: ReplicaChangeIds;
}

/** Caller pins the current revision and these receipts in the same SQLite transaction. */
export function readReplicaHistory(
  connection: OpenStudyDatabase,
  collectionId: string,
  revision: number,
  currentRevision: number,
): ReplicaHistory | null {
  const distance = currentRevision - revision;
  if (distance < 0 || distance > maxRevisions) return null;
  if (distance === 0) return { changes: [], touched: noChanges };
  const changes = connection.db
    .select({
      revision: commandReceipts.resultingRevision,
      operationId: commandReceipts.operationId,
      commandType: commandReceipts.commandType,
      json: commandReceipts.replicaChangesJson,
    })
    .from(commandReceipts)
    .where(
      and(
        eq(commandReceipts.collectionId, collectionId),
        gt(commandReceipts.resultingRevision, revision),
      ),
    )
    .orderBy(asc(commandReceipts.resultingRevision))
    .limit(maxRevisions + 1)
    .all();
  if (changes.length !== distance) return null;
  const history: ReplicaHistoryChange[] = [];
  const touched = Object.fromEntries(rowKinds.map((kind) => [kind, new Set<string>()])) as Record<
    (typeof rowKinds)[number],
    Set<string>
  >;
  let collection = false;
  let rows = 0;
  for (const [index, change] of changes.entries()) {
    if (change.revision !== revision + index + 1) return null;
    const ids = parseReplicaChanges(change.json);
    if (!ids) return null;
    for (const kind of rowKinds) {
      for (const id of ids[kind]) {
        if (touched[kind].has(id)) continue;
        touched[kind].add(id);
        rows++;
      }
    }
    collection ||= ids.collection;
    if (rows > maxChangedRows) return null;
    history.push({ ...ids, operationId: change.operationId, commandType: change.commandType });
  }
  return {
    changes: history,
    touched: {
      ...(Object.fromEntries(rowKinds.map((kind) => [kind, [...touched[kind]]])) as Record<
        (typeof rowKinds)[number],
        string[]
      >),
      collection,
    },
  };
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
