import {
  type CommandType,
  DEFAULT_TIMEZONE,
  type DomainCommandReceipt,
  isDeviceAuthoredCommand,
} from "@openstudy/domain";
import { and, asc, eq, gt, inArray } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
// Runtime import of the error class only; shared.ts imports this module's types alone.
import { type CommandExecutionContext, CommandExecutionError } from "./commands/shared";
import { parseJsonSafe } from "./row-mappers";
import { commandReceipts } from "./schema";

// ── Format: persisted in command_receipts.replica_changes_json ──────────────────────────

/** The stored shape of one Note edit. Only this module reads it. */
interface NoteEditRecord {
  readonly id: string;
  readonly fields: readonly string[];
  readonly tagKeys: readonly string[];
  /** Recorded by conversions; false when the source and target Note Type are the same. */
  readonly noteTypeChanged?: boolean;
  /** Only Tag membership changed. Receipts recorded before this existed omit it. */
  readonly tagsOnly?: boolean;
}

declare const noteEditBrand: unique symbol;
/** What a command did to one Note's values. Opaque: build it with `noteEdit`. */
export type NoteReplicaEdit = { readonly [noteEditBrand]: true };

const brand = (record: NoteEditRecord) => record as unknown as NoteReplicaEdit;

/** The only writers of Note edits. Record at most one per Note per receipt. */
export const noteEdit = {
  /** Field values and Tag memberships that changed, or that the User explicitly confirmed. */
  values(
    id: string,
    {
      fields = [],
      tagKeys = [],
    }: { readonly fields?: readonly string[]; readonly tagKeys?: readonly string[] },
  ): NoteReplicaEdit {
    return brand({ id, fields, tagKeys });
  },
  /** Only Tag membership changed. Recorded even for a convergent no-op. */
  tags(id: string, tagKeys: readonly string[]): NoteReplicaEdit {
    return brand({ id, fields: [], tagKeys, tagsOnly: true });
  },
  /** A Note Type conversion; `changed` is false when the Note keeps its Note Type. */
  noteType(id: string, changed: boolean): NoteReplicaEdit {
    return brand({ id, fields: [], tagKeys: [], noteTypeChanged: changed });
  },
};

/** Who changed `collections.timezone`, recorded on preference receipts for `movedFromUtcSinceCheckpoint`. */
export type TimezoneChangeRecord =
  | { readonly by: "server-move"; readonly timezone: string }
  | { readonly by: "user" };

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
  /** Recorded when a preference command writes `collections.timezone`. */
  readonly timezoneChange?: TimezoneChangeRecord;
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

const noChanges: Omit<ReplicaChangeIds, "noteEdits"> = {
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

/** A stored change with its Note edits readable. */
type StoredChanges = Omit<ReplicaChangeIds, "noteEdits"> & {
  readonly noteEdits?: readonly NoteEditRecord[];
};

/** Both must leave room for a full device queue: see `MAX_PENDING_CHANGES` in `@openstudy/domain`. */
const maxRevisions = 500;
const maxChangedRows = 2000;

function isIdList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((id) => typeof id === "string");
}

function isNoteEditRecord(edit: unknown): edit is NoteEditRecord {
  if (typeof edit !== "object" || edit === null) return false;
  const value = edit as Partial<NoteEditRecord>;
  return (
    typeof value.id === "string" &&
    isIdList(value.fields) &&
    isIdList(value.tagKeys) &&
    (value.noteTypeChanged === undefined || typeof value.noteTypeChanged === "boolean") &&
    (value.tagsOnly === undefined || typeof value.tagsOnly === "boolean")
  );
}

function isTimezoneChangeRecord(value: unknown): value is TimezoneChangeRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as { by?: unknown; timezone?: unknown };
  if (record.by === "user") return record.timezone === undefined;
  return record.by === "server-move" && typeof record.timezone === "string";
}

/** Receipts written before a row kind existed omit it; it was unchanged. */
function parseReplicaChanges(json: string | null): StoredChanges | null {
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
      (!Array.isArray(ids.noteEdits) || !ids.noteEdits.every(isNoteEditRecord))) ||
    (ids.timezoneChange !== undefined && !isTimezoneChangeRecord(ids.timezoneChange))
  )
    return null;
  return { ...noChanges, ...(value as Partial<StoredChanges>) };
}

/** One receipt after a revision, in ascending revision order. */
interface HistoryChange extends StoredChanges {
  readonly operationId: string;
  readonly commandType: string;
}

interface History {
  readonly changes: readonly HistoryChange[];
  readonly touched: ReplicaChangeIds;
}

/** Caller pins the current revision and these receipts in the same SQLite transaction. */
function readHistory(
  connection: OpenStudyDatabase,
  collectionId: string,
  revision: number,
  currentRevision: number,
): History | null {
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
  const history: HistoryChange[] = [];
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

/**
 * Every row changed after `revision`, for pulls and reseed replay. Null when the receipt stream
 * has a gap, spans more than 500 revisions or 2000 rows, or holds an unreadable receipt.
 * Caller pins the current revision and these receipts in the same SQLite transaction.
 */
export function readReplicaHistory(
  connection: OpenStudyDatabase,
  collectionId: string,
  revision: number,
  currentRevision: number,
): { readonly touched: ReplicaChangeIds } | null {
  const history = readHistory(connection, collectionId, revision, currentRevision);
  return history && { touched: history.touched };
}

export interface VerifiedDependency {
  readonly operationId: string;
  readonly commandType: string;
  readonly appliedAt: number;
  /** Null when the stored result does not parse. */
  readonly receipt: DomainCommandReceipt | null;
}

/**
 * Every Pending Change an offline command depends on must already have a receipt in this
 * Collection, or OFFLINE_DEPENDENCY_UNVERIFIED. Returns each receipt once.
 */
export function requireVerifiedDependencies(
  { connection, collectionId }: Pick<CommandExecutionContext, "connection" | "collectionId">,
  dependsOn: readonly string[],
): readonly VerifiedDependency[] {
  const required = [...new Set(dependsOn)];
  if (!required.length) return [];
  const verified = connection.db
    .select({
      operationId: commandReceipts.operationId,
      commandType: commandReceipts.commandType,
      appliedAt: commandReceipts.appliedAt,
      result: commandReceipts.resultJson,
    })
    .from(commandReceipts)
    .where(
      and(
        eq(commandReceipts.collectionId, collectionId),
        inArray(commandReceipts.operationId, required),
      ),
    )
    .all();
  if (verified.length !== required.length) {
    throw new CommandExecutionError(
      "OFFLINE_DEPENDENCY_UNVERIFIED",
      "A required Pending Change has not been verified.",
    );
  }
  return verified.map(({ result, ...dependency }) => ({
    ...dependency,
    receipt: parseJsonSafe<DomainCommandReceipt | null>(result, null),
  }));
}

const timezonePreferenceCommands = [
  "collection.update_preferences",
  "study_settings.offline_change",
] as const satisfies readonly CommandType[];

/**
 * Whether a device still on UTC made its change from a checkpoint before the upgrade moved the
 * Collection to its `current` time zone, with no later User time zone write. The move is not a
 * User's change, so the change is judged on UTC instead of conflicting; a later User write (even
 * one picking the same zone) ends that exception. `device` is the time zone the device was on:
 * one already moved on by an earlier Pending Change is judged on the Collection as it is.
 */
export function movedFromUtcSinceCheckpoint(
  {
    connection,
    collectionId,
    baseRevision,
  }: Pick<CommandExecutionContext, "connection" | "collectionId" | "baseRevision">,
  { device, current }: { readonly device: unknown; readonly current: string },
): boolean {
  if (device !== DEFAULT_TIMEZONE || baseRevision === null) return false;
  const receipts = connection.db
    .select({ json: commandReceipts.replicaChangesJson })
    .from(commandReceipts)
    .where(
      and(
        eq(commandReceipts.collectionId, collectionId),
        inArray(commandReceipts.commandType, timezonePreferenceCommands),
        gt(commandReceipts.resultingRevision, baseRevision),
      ),
    )
    .orderBy(asc(commandReceipts.resultingRevision))
    .all();
  let movedTo: string | null = null;
  for (const { json } of receipts) {
    const changes = parseReplicaChanges(json);
    if (!changes) return false;
    if (changes.timezoneChange?.by === "server-move") {
      movedTo = changes.timezoneChange.timezone;
    } else if (changes.timezoneChange?.by === "user") {
      movedTo = null;
    }
  }
  return movedTo === current;
}

export type OfflineBaseEntity = "note" | "card" | "deck";

export type OfflineBaseContext = Pick<
  CommandExecutionContext,
  "connection" | "collectionId" | "baseRevision" | "currentRevision"
>;

/**
 * What changed since a device checkpoint, seen from that device's saved base. A receipt after the
 * checkpoint is accounted for only when it is a verified dependency and a device-authored command;
 * every other receipt is external, including an online command whose operation ID was supplied.
 * Note questions consider only receipts that recorded the Note.
 */
export interface OfflineBase {
  /** An external receipt recorded this row. */
  changedExternally(entity: OfflineBaseEntity, id: string): boolean;
  /**
   * An external receipt recorded this Note other than as an independent Tag change. A Note Type
   * conversion maps fields and Cards but never writes Tags, so it may ignore those.
   */
  noteChangedBeyondTagsExternally(noteId: string): boolean;
  /** An external receipt converted this Note's Note Type. */
  noteTypeChangedExternally(noteId: string): boolean;
  /**
   * The last receipt that recorded a transition of this field (or an explicit resolution of it)
   * was external. A receipt that left the field unchanged neither accounts for it nor conflicts.
   */
  fieldChangedExternally(noteId: string, field: string): boolean;
  /** The last receipt that recorded a transition of this Tag membership was external. */
  tagChangedExternally(noteId: string, tagKey: string): boolean;
  /** An external receipt recorded this Tag, or recorded the Note without saying what changed. */
  tagMayHaveChangedExternally(noteId: string, tagKey: string): boolean;
}

interface ScannedChange {
  readonly change: HistoryChange;
  readonly external: boolean;
}

/** Commands that can change Scheduling State and add a Tag, but not Card generation. */
const schedulingOnlyCommands = [
  "review.record",
  "review.rate",
  "review.offline_rate",
] as const satisfies readonly CommandType[];

function noteEditFor(change: HistoryChange, noteId: string) {
  return change.noteEdits?.find(({ id }) => id === noteId);
}

/**
 * A list rather than a `tagsOnly` rule: receipts recorded before `tagsOnly` existed must keep
 * reading the same way.
 */
function isIndependentTagChange(change: HistoryChange, noteId: string): boolean {
  if (change.commandType === "note.bulk_update_tags") return true;
  if (
    change.cardIds.length &&
    !(schedulingOnlyCommands as readonly string[]).includes(change.commandType)
  )
    return false;
  const edit = noteEditFor(change, noteId);
  return Boolean(
    edit && !edit.noteTypeChanged && !edit.fields.length && (edit.tagsOnly || edit.tagKeys.length),
  );
}

const entityIds = {
  note: (change) => change.noteIds,
  card: (change) => change.cardIds,
  deck: (change) => change.deckIds,
} as const satisfies Record<OfflineBaseEntity, (change: HistoryChange) => readonly string[]>;

function offlineBase(scanned: readonly ScannedChange[]): OfflineBase {
  const externalNoteChanges = (noteId: string) =>
    scanned.filter(({ change, external }) => external && change.noteIds.includes(noteId));
  // Receipts are in ascending revision order, so a later accounted writer clears an earlier one.
  const lastWriterIsExternal = (
    noteId: string,
    written: (edit: NonNullable<ReturnType<typeof noteEditFor>>) => readonly string[],
    key: string,
  ) => {
    let lastExternal = false;
    for (const { change, external } of scanned) {
      if (!change.noteIds.includes(noteId)) continue;
      const edit = noteEditFor(change, noteId);
      if (edit && written(edit).includes(key)) lastExternal = external;
    }
    return lastExternal;
  };
  return {
    changedExternally: (entity, id) =>
      scanned.some(({ change, external }) => external && entityIds[entity](change).includes(id)),
    noteChangedBeyondTagsExternally: (noteId) =>
      externalNoteChanges(noteId).some(({ change }) => !isIndependentTagChange(change, noteId)),
    noteTypeChangedExternally: (noteId) =>
      externalNoteChanges(noteId).some(({ change }) =>
        Boolean(noteEditFor(change, noteId)?.noteTypeChanged),
      ),
    fieldChangedExternally: (noteId, field) =>
      lastWriterIsExternal(noteId, ({ fields }) => fields, field),
    tagChangedExternally: (noteId, tagKey) =>
      lastWriterIsExternal(noteId, ({ tagKeys }) => tagKeys, tagKey),
    tagMayHaveChangedExternally: (noteId, tagKey) =>
      externalNoteChanges(noteId).some(
        ({ change }) =>
          !change.noteEdits?.some(({ id }) => id === noteId) ||
          change.noteEdits.some(({ id, tagKeys }) => id === noteId && tagKeys.includes(tagKey)),
      ),
  };
}

function staleBase(): never {
  throw new CommandExecutionError(
    "STALE_BASE_REVISION",
    "The offline Collection checkpoint is no longer valid.",
  );
}

/**
 * The device's base at `ctx.baseRevision`. Throws STALE_BASE_REVISION when there is no base or the
 * history from it is incomplete or too large, then OFFLINE_DEPENDENCY_UNVERIFIED. Read-only: runs
 * inside the caller's command transaction, which pins the revision and the receipts.
 */
export function openOfflineBase(
  ctx: OfflineBaseContext,
  dependsOn: readonly string[],
): OfflineBase {
  const { connection, collectionId, baseRevision, currentRevision } = ctx;
  const history =
    baseRevision === null
      ? null
      : readHistory(connection, collectionId, baseRevision, currentRevision);
  if (!history) staleBase();
  requireVerifiedDependencies(ctx, dependsOn);
  const verified = new Set(dependsOn);
  return offlineBase(
    history.changes.map((change) => ({
      change,
      external: !(verified.has(change.operationId) && isDeviceAuthoredCommand(change.commandType)),
    })),
  );
}

/**
 * Everything recorded after an earlier `revision`, with no dependencies: every receipt is
 * external. Null when the history is incomplete or too large; the caller picks its error.
 */
export function openChangesSince(ctx: OfflineBaseContext, revision: number): OfflineBase | null {
  const history = readHistory(ctx.connection, ctx.collectionId, revision, ctx.currentRevision);
  return history && offlineBase(history.changes.map((change) => ({ change, external: true })));
}
