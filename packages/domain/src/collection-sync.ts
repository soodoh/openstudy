import type { CollectionSnapshot } from "./collection-snapshot";
import type { DomainCommand } from "./commands";
import type { Card, Note, NoteFieldKind, Tag } from "./models";
import { isValidEntityId } from "./validation/primitives";

export const OFFLINE_NOTE_EDIT_VERSION = 1;
export const OFFLINE_NOTE_EDIT_HEADER = "x-openstudy-offline-note-edits";
export type NoteFieldEdit = Extract<DomainCommand, { type: "note.edit_field" }>;

export interface PendingNoteEdit {
  readonly version: typeof OFFLINE_NOTE_EDIT_VERSION;
  readonly operationId: string;
  readonly collectionId: string;
  readonly baseRevision: number;
  readonly dependsOn: readonly string[];
  readonly command: NoteFieldEdit;
}

export function isOfflineEditableField(kind: NoteFieldKind): boolean {
  return kind === "rich_text" || kind === "plain_text";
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

/** V1 never replays unknown commands, versions, or dependency graphs. */
export function isSupportedPendingNoteEdit(value: unknown): value is PendingNoteEdit {
  if (
    !hasKeys(value, [
      "version",
      "operationId",
      "collectionId",
      "baseRevision",
      "dependsOn",
      "command",
    ])
  )
    return false;
  const { command, baseRevision } = value;
  if (
    value.version !== OFFLINE_NOTE_EDIT_VERSION ||
    !isValidEntityId(value.operationId) ||
    !isValidEntityId(value.collectionId) ||
    typeof baseRevision !== "number" ||
    !Number.isSafeInteger(baseRevision) ||
    baseRevision < 0 ||
    !Array.isArray(value.dependsOn) ||
    value.dependsOn.length !== 0 ||
    !hasKeys(command, ["type", "payload"]) ||
    command.type !== "note.edit_field"
  )
    return false;
  const { payload } = command;
  return (
    hasKeys(payload, ["id", "fieldName", "value"]) &&
    isValidEntityId(payload.id) &&
    typeof payload.fieldName === "string" &&
    payload.fieldName.length > 0 &&
    typeof payload.value === "string"
  );
}

export type CollectionCursor = CollectionSnapshot["cursor"];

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
