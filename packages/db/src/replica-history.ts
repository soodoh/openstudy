import { and, asc, eq, gt } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import { parseJsonSafe } from "./row-mappers";
import { commandReceipts } from "./schema";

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
