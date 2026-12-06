import type { CollectionSnapshot } from "./collection-snapshot";
import type { DomainCommand } from "./commands";
import type { Card, Note, NoteFieldKind, Tag } from "./models";
import { isValidEntityId } from "./validation/primitives";

export const MAX_OFFLINE_NOTE_FIELD_LENGTH = 65_536;
export const OFFLINE_NOTE_EDIT_VERSION = 1;
export const OFFLINE_NOTE_EDIT_HEADER = "x-openstudy-offline-note-edits";
export type NoteFieldEdit = Extract<DomainCommand, { type: "note.edit_field" }>;

export interface PendingNoteEdit {
  readonly version: typeof OFFLINE_NOTE_EDIT_VERSION;
  readonly operationId: string;
  readonly collectionId: string;
  readonly baseRevision: number;
  readonly syncEpoch: string;
  readonly dependsOn: readonly string[];
  readonly command: NoteFieldEdit;
}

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

/** V1 never replays unknown commands, versions, or dependency graphs. */
export function isSupportedPendingNoteEdit(value: unknown): value is PendingNoteEdit {
  if (
    !hasKeys(value, [
      "version",
      "operationId",
      "collectionId",
      "baseRevision",
      "syncEpoch",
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
    !isValidEntityId(value.syncEpoch) ||
    typeof baseRevision !== "number" ||
    !Number.isSafeInteger(baseRevision) ||
    baseRevision < 0 ||
    !Array.isArray(value.dependsOn) ||
    value.dependsOn.length !== 0 ||
    !hasKeys(command, ["type", "payload"]) ||
    command.type !== "note.edit_field"
  )
    return false;
  return isValidNoteFieldEditPayload(command.payload);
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
