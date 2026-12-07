import type { CollectionSnapshot, StudyUsageBaseline } from "./collection-snapshot";
import {
  DOMAIN_COMMAND_SCHEMA_VERSION,
  type DomainCommand,
  type DomainCommandEnvelope,
  type DomainCommandReceipt,
} from "./commands";
import { canonicalizeTagKey, normalizeDeckSegment, normalizeTag } from "./hierarchy";
import {
  isValidMediaAssetIdentifier,
  isValidSha256Hex,
  normalizeMediaFilename,
  normalizeMediaMimeType,
} from "./media";
import type {
  Card,
  CardTrashReason,
  Collection,
  Deck,
  DeckPreset,
  MediaAsset,
  Note,
  NoteFieldKind,
  NoteTypeKind,
  Tag,
} from "./models";
import type { TodayStatsBaseline } from "./today-stats";
import { isNoteFieldValues, isValidEntityId } from "./validation/primitives";
import { isOfflineRatingPayload, isOfflineUndoPayload } from "./validation/study";
import { isOfflineStudySettingsPayload } from "./validation/study-settings";

export const MAX_OFFLINE_NOTE_FIELD_LENGTH = 65_536;
export const MAX_PENDING_CHANGES = 50;
export const OFFLINE_NOTE_EDIT_VERSION = 1;
export const OFFLINE_NOTE_EDIT_HEADER = "x-openstudy-offline-note-edits";
export const OFFLINE_SYNC_USER_HEADER = "x-openstudy-offline-sync-user";
export type NoteFieldEdit = Extract<DomainCommand, { type: "note.edit_field" }>;

export const OFFLINE_NOTE_CHANGE_VERSION = 2;
export const OFFLINE_NOTE_AUTHOR_VERSION = 3;
export const OFFLINE_RATING_VERSION = 4;
export const OFFLINE_REVIEW_UNDO_VERSION = 5;
export const OFFLINE_TRASH_VERSION = 6;
export const OFFLINE_DECK_CHANGE_VERSION = 7;
export const OFFLINE_STUDY_SETTINGS_VERSION = 8;
/** Version range 9, 19–21 is reserved for offline Media Asset uploads. */
export const OFFLINE_MEDIA_UPLOAD_VERSION = 9;

export interface AuthoredCard {
  readonly id: string;
  readonly generationKey: string;
  readonly deckId: string;
}

export interface AuthoredCardTransition extends AuthoredCard {
  readonly trashed: boolean;
  readonly trashReason: CardTrashReason | null;
}

export interface OfflineNoteAuthoring {
  readonly id: string;
  readonly noteTypeId: string;
  readonly noteTypeUpdatedAt: number;
  readonly noteTypeName: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly tags: readonly string[];
  readonly cards: readonly AuthoredCard[];
  readonly transitions: readonly AuthoredCardTransition[];
  readonly dependsOn: readonly string[];
  readonly intent:
    | { readonly kind: "create"; readonly deckId: string }
    | { readonly kind: "update"; readonly deckId: string }
    | {
        readonly kind: "convert";
        readonly sourceNoteTypeId: string;
        readonly fieldMapping: Readonly<Record<string, string | null>>;
        readonly templateMapping: Readonly<Record<string, string | null>>;
      };
}

export type OfflineNoteChange =
  | {
      readonly kind: "field";
      readonly fieldName: string;
      readonly before: string;
      readonly value: string;
    }
  | { readonly kind: "tags"; readonly add: readonly string[]; readonly remove: readonly string[] }
  | { readonly kind: "trash" };

/**
 * Offline Trash and restore. Moving a Note to Trash stays a V2 Note change; purge is online only.
 * A restore names an active Home Deck only when the original one is in Trash on this device.
 */
export type OfflineTrashChange =
  | { readonly kind: "trash_card"; readonly id: string }
  | { readonly kind: "trash_deck"; readonly id: string }
  | { readonly kind: "restore_note"; readonly id: string; readonly targetDeckId: string | null }
  | { readonly kind: "restore_card"; readonly id: string; readonly targetDeckId: string | null }
  | { readonly kind: "restore_deck"; readonly id: string };

type OfflineNoteCommand = Extract<DomainCommand, { type: "note.offline_change" }>;

/**
 * One Deck hierarchy change. Rename and move carry the value the device saw so the
 * Instance can surface a concurrent change instead of overwriting it.
 */
export type OfflineDeckChange =
  | {
      readonly kind: "create";
      readonly parentDeckId: string | null;
      readonly name: string;
      readonly presetId: string;
    }
  | { readonly kind: "rename"; readonly before: string; readonly name: string }
  | {
      readonly kind: "move";
      readonly before: string | null;
      readonly parentDeckId: string | null;
    };

type OfflineDeckCommand = Extract<DomainCommand, { type: "deck.offline_change" }>;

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

export interface PendingNoteAuthoring extends PendingChangeCheckpoint {
  readonly version: typeof OFFLINE_NOTE_AUTHOR_VERSION;
  readonly command: Extract<DomainCommand, { type: "note.offline_author" }>;
}

export type SupportedPendingNoteChange =
  | LegacyPendingNoteEdit
  | PendingNoteChange
  | PendingNoteAuthoring;

export interface PendingRating extends PendingChangeCheckpoint {
  readonly version: typeof OFFLINE_RATING_VERSION;
  readonly command: Extract<DomainCommand, { type: "review.offline_rate" }>;
}

export interface PendingReviewUndo extends PendingChangeCheckpoint {
  readonly version: typeof OFFLINE_REVIEW_UNDO_VERSION;
  readonly command: Extract<DomainCommand, { type: "review.offline_undo" }>;
}

export interface PendingTrashChange extends PendingChangeCheckpoint {
  readonly version: typeof OFFLINE_TRASH_VERSION;
  readonly command: Extract<DomainCommand, { type: "trash.offline_change" }>;
}

export interface PendingDeckChange extends PendingChangeCheckpoint {
  readonly version: typeof OFFLINE_DECK_CHANGE_VERSION;
  readonly command: OfflineDeckCommand;
}

export interface PendingStudySettingsChange extends PendingChangeCheckpoint {
  readonly version: typeof OFFLINE_STUDY_SETTINGS_VERSION;
  readonly command: Extract<DomainCommand, { type: "study_settings.offline_change" }>;
}

/**
 * A new Media Asset attached offline. The bytes are stored on the device beside the ledger and
 * sent with this exact `media_asset.create` payload; the Instance recomputes and must match it.
 */
export interface PendingMediaUpload extends PendingChangeCheckpoint {
  readonly version: typeof OFFLINE_MEDIA_UPLOAD_VERSION;
  readonly command: Extract<DomainCommand, { type: "media_asset.create" }> & {
    readonly payload: { readonly isStaticTemplateAsset: false };
  };
}

export type SupportedPendingChange =
  | SupportedPendingNoteChange
  | PendingRating
  | PendingReviewUndo
  | PendingTrashChange
  | PendingDeckChange
  | PendingStudySettingsChange
  | PendingMediaUpload;

/** Whether the Instance needs the checkpoint revision a device saved an offline command against. */
const offlineCommandRequiresBaseRevision = {
  "note.edit_field": true,
  "note.offline_change": true,
  "note.offline_author": true,
  "review.offline_rate": true,
  "review.offline_undo": true,
  "trash.offline_change": true,
  "deck.offline_change": true,
  "study_settings.offline_change": true,
  // Online uploads use the same command without one.
  "media_asset.create": false,
} as const satisfies Record<SupportedPendingChange["command"]["type"], boolean>;

export function requiresOfflineBaseRevision(type: DomainCommand["type"]): boolean {
  return (
    Object.hasOwn(offlineCommandRequiresBaseRevision, type) &&
    offlineCommandRequiresBaseRevision[type as keyof typeof offlineCommandRequiresBaseRevision]
  );
}

const offlineEditableFields = {
  rich_text: true,
  plain_text: true,
  cloze_text: false,
  image_occlusion: false,
} satisfies Record<NoteFieldKind, boolean>;

const offlineAuthoringKinds = {
  standard: true,
  cloze: true,
  image_occlusion: true,
  programmable: false,
} satisfies Record<NoteTypeKind, boolean>;

export function isOfflineAuthorableNoteType(kind: NoteTypeKind): boolean {
  return offlineAuthoringKinds[kind];
}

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

function isOfflineTrashChange(value: unknown): value is OfflineTrashChange {
  if (hasKeys(value, ["kind", "id"])) {
    return (
      (value.kind === "trash_card" ||
        value.kind === "trash_deck" ||
        value.kind === "restore_deck") &&
      isValidEntityId(value.id)
    );
  }
  return (
    hasKeys(value, ["kind", "id", "targetDeckId"]) &&
    (value.kind === "restore_note" || value.kind === "restore_card") &&
    isValidEntityId(value.id) &&
    (value.targetDeckId === null || isValidEntityId(value.targetDeckId))
  );
}

export function isValidOfflineTrashPayload(
  value: unknown,
): value is PendingTrashChange["command"]["payload"] {
  return (
    hasKeys(value, ["change", "dependsOn"]) &&
    isOfflineTrashChange(value.change) &&
    Array.isArray(value.dependsOn) &&
    value.dependsOn.length <= MAX_PENDING_CHANGES &&
    value.dependsOn.every(isValidEntityId) &&
    new Set(value.dependsOn).size === value.dependsOn.length
  );
}

function isDeckName(value: unknown): value is string {
  return typeof value === "string" && normalizeDeckSegment(value) === value;
}

function isParentDeckId(value: unknown): value is string | null {
  return value === null || isValidEntityId(value);
}

export function isValidOfflineDeckChangePayload(
  value: unknown,
): value is OfflineDeckCommand["payload"] {
  if (
    !hasKeys(value, ["id", "change", "dependsOn"]) ||
    !isValidEntityId(value.id) ||
    !Array.isArray(value.dependsOn) ||
    value.dependsOn.length > MAX_PENDING_CHANGES ||
    !value.dependsOn.every(isValidEntityId) ||
    new Set(value.dependsOn).size !== value.dependsOn.length
  )
    return false;
  const { id, change } = value;
  if (hasKeys(change, ["kind", "parentDeckId", "name", "presetId"]) && change.kind === "create")
    return (
      isParentDeckId(change.parentDeckId) &&
      change.parentDeckId !== id &&
      isDeckName(change.name) &&
      isValidEntityId(change.presetId)
    );
  if (hasKeys(change, ["kind", "before", "name"]) && change.kind === "rename")
    return isDeckName(change.before) && isDeckName(change.name) && change.before !== change.name;
  return (
    hasKeys(change, ["kind", "before", "parentDeckId"]) &&
    change.kind === "move" &&
    isParentDeckId(change.before) &&
    isParentDeckId(change.parentDeckId) &&
    change.parentDeckId !== id &&
    change.before !== change.parentDeckId
  );
}

function isAuthoredCard(card: Record<keyof AuthoredCard, unknown>): boolean {
  return (
    isValidEntityId(card.id) &&
    isValidEntityId(card.deckId) &&
    typeof card.generationKey === "string" &&
    card.generationKey.length > 0 &&
    card.generationKey.length <= 1024
  );
}

function isConversionMapping(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length <= 100 &&
    entries.every(
      ([key, mapped]) =>
        key.length > 0 &&
        key.length <= 256 &&
        (mapped === null ||
          (typeof mapped === "string" && mapped.length > 0 && mapped.length <= 256)),
    )
  );
}

export function isValidOfflineNoteAuthoring(value: unknown): value is OfflineNoteAuthoring {
  if (
    !hasKeys(value, [
      "id",
      "noteTypeId",
      "noteTypeUpdatedAt",
      "noteTypeName",
      "fields",
      "tags",
      "cards",
      "transitions",
      "dependsOn",
      "intent",
    ])
  )
    return false;
  const { cards, transitions, dependsOn, intent } = value;
  return (
    isValidEntityId(value.id) &&
    isValidEntityId(value.noteTypeId) &&
    Number.isSafeInteger(value.noteTypeUpdatedAt) &&
    typeof value.noteTypeName === "string" &&
    value.noteTypeName.length <= 256 &&
    isNoteFieldValues(value.fields) &&
    isTagList(value.tags) &&
    Array.isArray(cards) &&
    cards.length <= 1000 &&
    cards.every(
      (card) => hasKeys(card, ["id", "generationKey", "deckId"]) && isAuthoredCard(card),
    ) &&
    Array.isArray(transitions) &&
    transitions.length <= 1000 &&
    transitions.every(
      (card) =>
        hasKeys(card, ["id", "generationKey", "deckId", "trashed", "trashReason"]) &&
        isAuthoredCard(card) &&
        typeof card.trashed === "boolean" &&
        [null, "orphan", "deck", "manual", "note"].includes(
          card.trashReason as CardTrashReason | null,
        ),
    ) &&
    new Set([...cards, ...transitions].map(({ id }) => id)).size ===
      cards.length + transitions.length &&
    new Set(cards.map(({ generationKey }) => generationKey)).size === cards.length &&
    Array.isArray(dependsOn) &&
    dependsOn.length <= MAX_PENDING_CHANGES &&
    dependsOn.every(isValidEntityId) &&
    new Set(dependsOn).size === dependsOn.length &&
    ((hasKeys(intent, ["kind", "deckId"]) &&
      isValidEntityId(intent.deckId) &&
      (intent.kind === "update" ||
        // A new Note can depend on a Deck created on the same device and on uploads of the
        // Media Assets it references.
        (intent.kind === "create" && cards.length > 0 && !transitions.length))) ||
      (hasKeys(intent, ["kind", "sourceNoteTypeId", "fieldMapping", "templateMapping"]) &&
        intent.kind === "convert" &&
        isValidEntityId(intent.sourceNoteTypeId) &&
        intent.sourceNoteTypeId !== value.noteTypeId &&
        isConversionMapping(intent.fieldMapping) &&
        isConversionMapping(intent.templateMapping)))
  );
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
    if (value.version === OFFLINE_NOTE_AUTHOR_VERSION) {
      return (
        isValidChangeCheckpoint(value) &&
        hasKeys(value.command, ["type", "payload"]) &&
        value.command.type === "note.offline_author" &&
        isValidOfflineNoteAuthoring(value.command.payload) &&
        !value.command.payload.dependsOn.some((id) => id === value.operationId)
      );
    }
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

/** The payload is already normalized exactly as the Instance would publish it. */
export function isValidOfflineMediaUploadPayload(
  value: unknown,
): value is PendingMediaUpload["command"]["payload"] {
  return (
    hasKeys(value, [
      "id",
      "originalFilename",
      "mimeType",
      "byteSize",
      "sha256",
      "isStaticTemplateAsset",
    ]) &&
    isValidMediaAssetIdentifier(value.id) &&
    isValidEntityId(value.id) &&
    typeof value.originalFilename === "string" &&
    normalizeMediaFilename(value.originalFilename) === value.originalFilename &&
    typeof value.mimeType === "string" &&
    normalizeMediaMimeType(value.mimeType) === value.mimeType &&
    Number.isSafeInteger(value.byteSize) &&
    (value.byteSize as number) > 0 &&
    isValidSha256Hex(value.sha256) &&
    value.isStaticTemplateAsset === false
  );
}

export function isSupportedPendingChange(value: unknown): value is SupportedPendingChange {
  if (
    hasKeys(value, [...checkpointKeys, "version", "command"]) &&
    value.version === OFFLINE_MEDIA_UPLOAD_VERSION
  ) {
    return (
      isValidChangeCheckpoint(value) &&
      hasKeys(value.command, ["type", "payload"]) &&
      value.command.type === "media_asset.create" &&
      isValidOfflineMediaUploadPayload(value.command.payload)
    );
  }
  if (
    hasKeys(value, [...checkpointKeys, "version", "command"]) &&
    value.version === OFFLINE_STUDY_SETTINGS_VERSION
  ) {
    return (
      isValidChangeCheckpoint(value) &&
      hasKeys(value.command, ["type", "payload"]) &&
      value.command.type === "study_settings.offline_change" &&
      isOfflineStudySettingsPayload(value.command.payload) &&
      !value.command.payload.dependsOn.includes(value.operationId as string)
    );
  }
  if (
    hasKeys(value, [...checkpointKeys, "version", "command"]) &&
    value.version === OFFLINE_TRASH_VERSION
  ) {
    return (
      isValidChangeCheckpoint(value) &&
      hasKeys(value.command, ["type", "payload"]) &&
      value.command.type === "trash.offline_change" &&
      isValidOfflineTrashPayload(value.command.payload) &&
      !value.command.payload.dependsOn.includes(value.operationId as string)
    );
  }
  if (
    hasKeys(value, [...checkpointKeys, "version", "command"]) &&
    value.version === OFFLINE_DECK_CHANGE_VERSION
  ) {
    return (
      isValidChangeCheckpoint(value) &&
      hasKeys(value.command, ["type", "payload"]) &&
      value.command.type === "deck.offline_change" &&
      isValidOfflineDeckChangePayload(value.command.payload) &&
      !value.command.payload.dependsOn.includes(value.operationId as string)
    );
  }
  if (
    hasKeys(value, [...checkpointKeys, "version", "command"]) &&
    value.version === OFFLINE_REVIEW_UNDO_VERSION
  ) {
    return (
      isValidChangeCheckpoint(value) &&
      hasKeys(value.command, ["type", "payload"]) &&
      value.command.type === "review.offline_undo" &&
      isOfflineUndoPayload(value.command.payload) &&
      value.command.payload.ratingOperationId !== value.operationId
    );
  }
  if (
    hasKeys(value, [...checkpointKeys, "version", "command"]) &&
    value.version === OFFLINE_RATING_VERSION
  ) {
    return (
      isValidChangeCheckpoint(value) &&
      hasKeys(value.command, ["type", "payload"]) &&
      value.command.type === "review.offline_rate" &&
      isOfflineRatingPayload(value.command.payload) &&
      !value.command.payload.dependsOn.includes(value.operationId as string)
    );
  }
  return isSupportedPendingNoteChange(value);
}

export function offlineCommandEnvelope(edit: SupportedPendingChange): DomainCommandEnvelope {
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

/**
 * Pull format the browser declares so an older shell that cannot apply a row kind
 * reseeds instead of silently skipping it. 1 (or absent): Notes, Cards, Tags only.
 * 2: also Decks, Deck Presets, Media Assets, and the Collection row.
 */
export const COLLECTION_PULL_VERSION = 2;

export type CollectionPull =
  | { readonly kind: "reseed-required" }
  | {
      readonly kind: "changes";
      readonly from: CollectionCursor;
      readonly cursor: CollectionCursor;
      readonly updatedAt: number;
      readonly studyUsage: StudyUsageBaseline;
      /** Today's eligible Reviews at `cursor`; older Instances omit it. */
      readonly todayStats?: TodayStatsBaseline;
      /** Canonical Collection row (preferences included) at `cursor`. */
      readonly collection: Collection;
      readonly notes: ReplicaRows<Note>;
      readonly cards: ReplicaRows<Card>;
      readonly tags: ReplicaRows<Tag>;
      readonly decks: ReplicaRows<Deck>;
      readonly deckPresets: ReplicaRows<DeckPreset>;
      readonly mediaAssets: ReplicaRows<MediaAsset>;
    };
