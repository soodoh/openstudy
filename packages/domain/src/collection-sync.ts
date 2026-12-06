import type { CollectionSnapshot } from "./collection-snapshot";
import {
  DOMAIN_COMMAND_SCHEMA_VERSION,
  type DomainCommand,
  type DomainCommandEnvelope,
  type DomainCommandReceipt,
} from "./commands";
import { canonicalizeTagKey, normalizeTag } from "./hierarchy";
import type { Card, Note, NoteFieldKind, Tag } from "./models";
import { isValidEntityId } from "./validation/primitives";

export const MAX_OFFLINE_NOTE_FIELD_LENGTH = 65_536;
export const MAX_PENDING_CHANGES = 50;
export const OFFLINE_NOTE_EDIT_VERSION = 1;
export const OFFLINE_NOTE_EDIT_HEADER = "x-openstudy-offline-note-edits";
export const OFFLINE_SYNC_USER_HEADER = "x-openstudy-offline-sync-user";
export type NoteFieldEdit = Extract<DomainCommand, { type: "note.edit_field" }>;

export const OFFLINE_NOTE_CHANGE_VERSION = 2;

export type OfflineNoteChange =
  | {
      readonly kind: "field";
      readonly fieldName: string;
      readonly before: string;
      readonly value: string;
    }
  | { readonly kind: "tags"; readonly add: readonly string[]; readonly remove: readonly string[] }
  | { readonly kind: "trash" };

type OfflineNoteCommand = Extract<DomainCommand, { type: "note.offline_change" }>;

interface PendingChangeCheckpoint {
  readonly operationId: string;
  readonly collectionId: string;
  readonly baseRevision: number;
  readonly syncEpoch: string;
}

export interface LegacyPendingNoteEdit extends PendingChangeCheckpoint {
  readonly version: typeof OFFLINE_NOTE_EDIT_VERSION;
  readonly dependsOn: readonly string[];
  readonly command: NoteFieldEdit;
}

export interface PendingNoteChange extends PendingChangeCheckpoint {
  readonly version: typeof OFFLINE_NOTE_CHANGE_VERSION;
  readonly command: OfflineNoteCommand;
}

export type SupportedPendingNoteChange = LegacyPendingNoteEdit | PendingNoteChange;

const offlineEditableFields = {
  rich_text: true,
  plain_text: true,
  cloze_text: false,
  image_occlusion: false,
} satisfies Record<NoteFieldKind, boolean>;

export function isOfflineEditableField(kind: NoteFieldKind): boolean {
  return offlineEditableFields[kind];
}

function hasKeys<K extends string>(
  value: unknown,
  keys: readonly K[],
): value is Record<K, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

export function isValidNoteFieldEditPayload(value: unknown): value is NoteFieldEdit["payload"] {
  return (
    hasKeys(value, ["id", "fieldName", "value"]) &&
    isValidEntityId(value.id) &&
    typeof value.fieldName === "string" &&
    value.fieldName.length > 0 &&
    typeof value.value === "string" &&
    value.value.length <= MAX_OFFLINE_NOTE_FIELD_LENGTH
  );
}

function isTagList(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length <= 100 &&
    value.every((tag) => typeof tag === "string" && tag.length <= 256 && normalizeTag(tag) !== null)
  );
}

export function mergeOfflineNoteTags(
  current: readonly string[],
  { add, remove }: Pick<Extract<OfflineNoteChange, { kind: "tags" }>, "add" | "remove">,
): readonly string[] {
  const next = new Map(current.map((tag) => [canonicalizeTagKey(tag), tag]));
  for (const tag of remove) next.delete(canonicalizeTagKey(tag));
  for (const tag of add) {
    const key = canonicalizeTagKey(tag);
    const normalized = normalizeTag(tag);
    if (normalized && !next.has(key)) next.set(key, normalized);
  }
  return [...next.values()];
}

export function isValidOfflineNoteChangePayload(
  value: unknown,
): value is OfflineNoteCommand["payload"] {
  if (
    !hasKeys(value, ["id", "change", "dependsOn", "resolution"]) ||
    !isValidEntityId(value.id) ||
    typeof value.resolution !== "boolean" ||
    !Array.isArray(value.dependsOn) ||
    value.dependsOn.length > 50 ||
    !value.dependsOn.every(isValidEntityId) ||
    new Set(value.dependsOn).size !== value.dependsOn.length
  )
    return false;
  const { change } = value;
  if (hasKeys(change, ["kind", "fieldName", "before", "value"]) && change.kind === "field") {
    return (
      typeof change.before === "string" &&
      change.before.length <= MAX_OFFLINE_NOTE_FIELD_LENGTH &&
      isValidNoteFieldEditPayload({
        id: value.id,
        fieldName: change.fieldName,
        value: change.value,
      })
    );
  }
  if (
    hasKeys(change, ["kind", "add", "remove"]) &&
    change.kind === "tags" &&
    isTagList(change.add) &&
    isTagList(change.remove)
  ) {
    const removed = new Set(change.remove.map(canonicalizeTagKey));
    return (
      change.add.length + change.remove.length > 0 &&
      change.add.every((tag) => !removed.has(canonicalizeTagKey(tag)))
    );
  }
  return hasKeys(change, ["kind"]) && change.kind === "trash";
}

const checkpointKeys = ["operationId", "collectionId", "baseRevision", "syncEpoch"] as const;

function isValidChangeCheckpoint({
  operationId,
  collectionId,
  baseRevision,
  syncEpoch,
}: Record<(typeof checkpointKeys)[number], unknown>): boolean {
  return (
    isValidEntityId(operationId) &&
    isValidEntityId(collectionId) &&
    isValidEntityId(syncEpoch) &&
    typeof baseRevision === "number" &&
    Number.isSafeInteger(baseRevision) &&
    baseRevision >= 0
  );
}

/** Unknown versions and unsupported commands are never replayed. */
export function isSupportedPendingNoteChange(value: unknown): value is SupportedPendingNoteChange {
  if (hasKeys(value, [...checkpointKeys, "version", "command"])) {
    return (
      value.version === OFFLINE_NOTE_CHANGE_VERSION &&
      isValidChangeCheckpoint(value) &&
      hasKeys(value.command, ["type", "payload"]) &&
      value.command.type === "note.offline_change" &&
      isValidOfflineNoteChangePayload(value.command.payload) &&
      !value.command.payload.dependsOn.some((id) => id === value.operationId)
    );
  }
  return isSupportedLegacyNoteEdit(value);
}

export function isSupportedLegacyNoteEdit(value: unknown): value is LegacyPendingNoteEdit {
  if (!hasKeys(value, [...checkpointKeys, "version", "dependsOn", "command"])) return false;
  const { command } = value;
  if (
    value.version !== OFFLINE_NOTE_EDIT_VERSION ||
    !isValidChangeCheckpoint(value) ||
    !Array.isArray(value.dependsOn) ||
    value.dependsOn.length !== 0 ||
    !hasKeys(command, ["type", "payload"]) ||
    command.type !== "note.edit_field"
  )
    return false;
  return isValidNoteFieldEditPayload(command.payload);
}

export function offlineCommandEnvelope(edit: SupportedPendingNoteChange): DomainCommandEnvelope {
  return {
    schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
    operationId: edit.operationId,
    collectionId: edit.collectionId,
    baseRevision: edit.baseRevision,
    command: edit.command,
  };
}

export type CollectionCursor = CollectionSnapshot["cursor"];

export interface CollectionReseed {
  readonly snapshot: CollectionSnapshot;
  readonly sameInstanceHistory: boolean;
  readonly verified: readonly DomainCommandReceipt[];
  readonly replayable: readonly string[];
}

export interface ReplicaRows<T> {
  readonly upserts: readonly T[];
  readonly deletedIds: readonly string[];
}

export type CollectionPull =
  | { readonly kind: "reseed-required" }
  | {
      readonly kind: "changes";
      readonly from: CollectionCursor;
      readonly cursor: CollectionCursor;
      readonly updatedAt: number;
      readonly notes: ReplicaRows<Note>;
      readonly cards: ReplicaRows<Card>;
      readonly tags: ReplicaRows<Tag>;
    };
