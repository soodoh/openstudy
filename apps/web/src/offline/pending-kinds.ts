import {
  type CollectionCursor,
  OFFLINE_DECK_CHANGE_VERSION,
  OFFLINE_MEDIA_UPLOAD_VERSION,
  OFFLINE_NOTE_AUTHOR_VERSION,
  OFFLINE_NOTE_CHANGE_VERSION,
  OFFLINE_NOTE_EDIT_VERSION,
  OFFLINE_RATING_VERSION,
  OFFLINE_REVIEW_UNDO_VERSION,
  OFFLINE_STUDY_SETTINGS_VERSION,
  OFFLINE_TRASH_VERSION,
  type PendingChangeCheckpoint,
  type PendingVersion,
  type SupportedPendingChange,
} from "@openstudy/domain";
import { createOperationId } from "../lib/operation-id";
import { deckChange } from "./pending-kinds/deck-change";
import { mediaUpload } from "./pending-kinds/media-upload";
import { noteAuthor } from "./pending-kinds/note-author";
import { noteChange } from "./pending-kinds/note-change";
import { noteEdit } from "./pending-kinds/note-edit";
import { rating } from "./pending-kinds/rating";
import { settings } from "./pending-kinds/settings";
import { trash } from "./pending-kinds/trash";
import type { PendingEdit, PendingKind } from "./pending-kinds/types";
import { undo } from "./pending-kinds/undo";

export type { PendingEdit, PendingEntry, PendingKind } from "./pending-kinds/types";

/**
 * Every Pending Change version the device can save, upload, or resolve, keyed by the domain's
 * `PendingVersion`. A new version is a compile error until its entry exists here. Payload
 * validation, command types, and replay requirements stay in `@openstudy/domain`.
 */
const PENDING_KINDS = {
  [OFFLINE_NOTE_EDIT_VERSION]: noteEdit,
  [OFFLINE_NOTE_CHANGE_VERSION]: noteChange,
  [OFFLINE_NOTE_AUTHOR_VERSION]: noteAuthor,
  [OFFLINE_RATING_VERSION]: rating,
  [OFFLINE_REVIEW_UNDO_VERSION]: undo,
  [OFFLINE_TRASH_VERSION]: trash,
  [OFFLINE_DECK_CHANGE_VERSION]: deckChange,
  [OFFLINE_STUDY_SETTINGS_VERSION]: settings,
  [OFFLINE_MEDIA_UPLOAD_VERSION]: mediaUpload,
} as const satisfies { readonly [V in PendingVersion]: PendingKind<PendingEdit<V>> };

/** The entry of a supported change's own version. Callers check `isSupportedPendingChange` first. */
export function pendingKind<E extends SupportedPendingChange>(edit: E): PendingKind<E> {
  return PENDING_KINDS[edit.version] as unknown as PendingKind<E>;
}

/**
 * The envelope of a new Pending Change saved against the displayed checkpoint. Null when the
 * replica predates sync epochs or the browser can't create an operation ID.
 */
export function pendingCheckpoint(
  { collectionId, revision: baseRevision, syncEpoch }: CollectionCursor,
  operationId: string | undefined = createOperationId(),
): PendingChangeCheckpoint | null {
  return operationId && syncEpoch ? { operationId, collectionId, baseRevision, syncEpoch } : null;
}
