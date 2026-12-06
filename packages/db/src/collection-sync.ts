import type { CollectionCursor, CollectionPull, ReplicaRows } from "@openstudy/domain";
import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import { loadCollectionTagNamesByNoteId } from "./note-tag-queries";
import { readSyncEpoch } from "./replica-epoch";
import { mapCardRow, mapNoteRow, parseJsonSafe } from "./row-mappers";
import { cards, collections, commandReceipts, notes, tags } from "./schema";

import { loadStudyUsageBaseline } from "./study-queries";

interface NoteReplicaEdit {
  readonly id: string;
  readonly fields: readonly string[];
  readonly tagKeys: readonly string[];
  readonly noteTypeChanged?: boolean;
  readonly tagsOnly?: boolean;
}

export interface ReplicaChangeIds {
  readonly noteIds: readonly string[];
  readonly cardIds: readonly string[];
  readonly tagIds: readonly string[];
  /** Field or membership transitions and explicit resolutions, not implicit convergence. */
  readonly noteEdits?: readonly NoteReplicaEdit[];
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
  if (distance === 0) return { changes: [], touched: { noteIds: [], cardIds: [], tagIds: [] } };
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
  const noteIds = new Set<string>();
  const cardIds = new Set<string>();
  const tagIds = new Set<string>();
  for (const [index, change] of changes.entries()) {
    if (change.revision !== revision + index + 1) return null;
    const ids = parseJsonSafe<Partial<ReplicaChangeIds> | null>(change.json, null);
    if (
      !ids ||
      !isIdList(ids.noteIds) ||
      !isIdList(ids.cardIds) ||
      !isIdList(ids.tagIds) ||
      (ids.noteEdits !== undefined &&
        (!Array.isArray(ids.noteEdits) || !ids.noteEdits.every(isNoteReplicaEdit)))
    )
      return null;
    for (const id of ids.noteIds) noteIds.add(id);
    for (const id of ids.cardIds) cardIds.add(id);
    for (const id of ids.tagIds) tagIds.add(id);
    if (noteIds.size + cardIds.size + tagIds.size > maxChangedRows) return null;
    history.push({
      noteIds: ids.noteIds,
      cardIds: ids.cardIds,
      tagIds: ids.tagIds,
      noteEdits: ids.noteEdits,
      operationId: change.operationId,
      commandType: change.commandType,
    });
  }
  return {
    changes: history,
    touched: { noteIds: [...noteIds], cardIds: [...cardIds], tagIds: [...tagIds] },
  };
}

function replicaRows<T extends { readonly id: string }>(
  changedIds: readonly string[],
  upserts: readonly T[],
): ReplicaRows<T> {
  const present = new Set(upserts.map(({ id }) => id));
  return { upserts, deletedIds: changedIds.filter((id) => !present.has(id)) };
}

/** Resolve all touched IDs to their canonical values at one pinned SQLite checkpoint. */
export function pullCollectionChanges(
  connection: OpenStudyDatabase,
  userId: string,
  from: CollectionCursor,
): CollectionPull | null {
  const { db, sqlite } = connection;
  const { collectionId, revision } = from;
  return sqlite.transaction((): CollectionPull | null => {
    const collection = db
      .select({
        id: collections.id,
        revision: collections.revision,
        updatedAt: collections.updatedAt,
        timezone: collections.timezone,
        dayRolloverHour: collections.dayRolloverHour,
      })
      .from(collections)
      .where(and(eq(collections.id, collectionId), eq(collections.userId, userId)))
      .get();
    if (!collection) return null;
    if (from.syncEpoch !== readSyncEpoch(connection, collectionId)) return reseed;
    const history = readReplicaHistory(connection, collectionId, revision, collection.revision);
    if (!history) return reseed;
    const { noteIds: noteKeys, cardIds: cardKeys, tagIds: tagKeys } = history.touched;
    const noteRows = noteKeys.length
      ? db
          .select()
          .from(notes)
          .where(and(eq(notes.collectionId, collectionId), inArray(notes.id, noteKeys)))
          .all()
      : [];
    const cardRows = cardKeys.length
      ? db
          .select()
          .from(cards)
          .where(and(eq(cards.collectionId, collectionId), inArray(cards.id, cardKeys)))
          .all()
      : [];
    const tagRows = tagKeys.length
      ? db
          .select()
          .from(tags)
          .where(and(eq(tags.collectionId, collectionId), inArray(tags.id, tagKeys)))
          .all()
      : [];
    const tagsByNote = loadCollectionTagNamesByNoteId(
      connection,
      collectionId,
      noteRows.map(({ id }) => id),
    );
    return {
      kind: "changes",
      from,
      cursor: { ...from, revision: collection.revision },
      updatedAt: collection.updatedAt,
      studyUsage: loadStudyUsageBaseline(connection, collection, Date.now()),
      notes: replicaRows(
        noteKeys,
        noteRows.map((row) => mapNoteRow(row, tagsByNote.get(row.id) ?? [])),
      ),
      cards: replicaRows(cardKeys, cardRows.map(mapCardRow)),
      tags: replicaRows(tagKeys, tagRows),
    };
  })();
}
