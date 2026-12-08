import {
  isSupportedPendingChange,
  OFFLINE_DECK_CHANGE_VERSION,
  OFFLINE_MEDIA_UPLOAD_VERSION,
  OFFLINE_NOTE_AUTHOR_VERSION,
  OFFLINE_NOTE_CHANGE_VERSION,
  OFFLINE_NOTE_EDIT_VERSION,
  OFFLINE_RATING_VERSION,
  OFFLINE_REVIEW_UNDO_VERSION,
  OFFLINE_STUDY_SETTINGS_VERSION,
  OFFLINE_TRASH_VERSION,
  type PendingVersion,
  type SupportedPendingChange,
} from "@openstudy/domain";
import { deckChange } from "./pending-kinds/deck-change";
import { mediaUpload } from "./pending-kinds/media-upload";
import { noteAuthor } from "./pending-kinds/note-author";
import { noteChange } from "./pending-kinds/note-change";
import { noteEdit } from "./pending-kinds/note-edit";
import { rating } from "./pending-kinds/rating";
import { settings } from "./pending-kinds/settings";
import { footprint } from "./pending-kinds/shared";
import { trash } from "./pending-kinds/trash";
import type { PendingEdit, PendingFootprint, PendingKind } from "./pending-kinds/types";
import { undo } from "./pending-kinds/undo";
import type { OfflinePendingChange } from "./sync-ledger";

export { pendingCheckpoint } from "./pending-kinds/shared";
export type {
  CardWrite,
  ChangeView,
  DeckWrite,
  NoteWrite,
  PendingEdit,
  PendingEntry,
  PendingFootprint,
  PendingKind,
  TagWrite,
} from "./pending-kinds/types";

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

const NO_FOOTPRINT = footprint();

/** What a saved change wrote on this device; a change this version cannot read wrote nothing it can name. */
export function pendingFootprint(entry: OfflinePendingChange): PendingFootprint {
  const { edit } = entry;
  return isSupportedPendingChange(edit)
    ? pendingKind(edit).footprint({ ...entry, edit })
    : NO_FOOTPRINT;
}
