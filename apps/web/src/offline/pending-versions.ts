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

type PendingEdit<V extends PendingVersion> = Extract<SupportedPendingChange, { version: V }>;

/** How the device treats one Pending Change version, so adding a version is one exhaustive entry. */
interface PendingVersionTraits<E extends SupportedPendingChange> {
  /**
   * The local view shows this change only while it and its dependencies are clean, so a
   * rejected or proposed change never shapes it (and a coupled change shows whole or not at all).
   */
  readonly projectsOnlyWhenClean: (edit: E) => boolean;
  /** The upload payload with verified dependency receipts as `dependsOn`, when it carries them. */
  readonly withDependencies: (edit: E, dependsOn: readonly string[]) => E;
  /** Held after recovery when the Instance cannot verify it ran or can be replayed safely. */
  readonly unverifiedMessage: string;
  /** The Sync Hub action that drops a rejected change without writing, when not "Keep Instance". */
  readonly dismissLabel?: string;
}

const always = () => true;
const never = () => false;
const unchanged = <E>(edit: E) => edit;

function sendDependencies<
  E extends { readonly command: { readonly payload: { readonly dependsOn: readonly string[] } } },
>(edit: E, dependsOn: readonly string[]): E {
  return { ...edit, command: { ...edit.command, payload: { ...edit.command.payload, dependsOn } } };
}

const unverifiedChange =
  "The Instance cannot verify whether this change ran or can be safely replayed. It remains on this device.";
const unverifiedReview =
  "The Instance cannot verify whether this Review change ran or can be safely replayed. It remains on this device.";

const pendingVersions: { readonly [V in PendingVersion]: PendingVersionTraits<PendingEdit<V>> } = {
  [OFFLINE_NOTE_EDIT_VERSION]: {
    projectsOnlyWhenClean: never,
    withDependencies: unchanged,
    unverifiedMessage: unverifiedChange,
  },
  [OFFLINE_NOTE_CHANGE_VERSION]: {
    // A field or Tag edit merges independently; moving the Note to Trash hides it entirely.
    projectsOnlyWhenClean: (edit) => edit.command.payload.change.kind === "trash",
    withDependencies: sendDependencies,
    unverifiedMessage: unverifiedChange,
  },
  [OFFLINE_NOTE_AUTHOR_VERSION]: {
    projectsOnlyWhenClean: always,
    withDependencies: sendDependencies,
    unverifiedMessage: unverifiedChange,
  },
  [OFFLINE_RATING_VERSION]: {
    projectsOnlyWhenClean: always,
    withDependencies: sendDependencies,
    unverifiedMessage: unverifiedReview,
    dismissLabel: "Dismiss rating",
  },
  [OFFLINE_REVIEW_UNDO_VERSION]: {
    projectsOnlyWhenClean: always,
    withDependencies: unchanged,
    unverifiedMessage: unverifiedReview,
    dismissLabel: "Dismiss Undo",
  },
  [OFFLINE_TRASH_VERSION]: {
    projectsOnlyWhenClean: always,
    withDependencies: sendDependencies,
    unverifiedMessage: unverifiedChange,
  },
  [OFFLINE_DECK_CHANGE_VERSION]: {
    // A Deck change shows whole or not at all, so its subtree never partially moves.
    projectsOnlyWhenClean: always,
    withDependencies: sendDependencies,
    unverifiedMessage:
      "The Instance cannot verify whether this Deck change ran or can be safely replayed. It remains on this device.",
  },
  [OFFLINE_STUDY_SETTINGS_VERSION]: {
    // Rejected settings must not keep shaping local study rules.
    projectsOnlyWhenClean: always,
    withDependencies: sendDependencies,
    unverifiedMessage:
      "The Instance cannot verify whether this settings change ran or can be safely replayed. It remains on this device.",
  },
  [OFFLINE_MEDIA_UPLOAD_VERSION]: {
    // It changes no projected rows; the bytes stay on the device until verification.
    projectsOnlyWhenClean: never,
    withDependencies: unchanged,
    unverifiedMessage:
      "The Instance cannot verify whether this file was uploaded or can be safely uploaded again. It remains on this device.",
  },
};

/** The traits of a change's own version. */
export function pendingVersionTraits<E extends SupportedPendingChange>(
  edit: E,
): PendingVersionTraits<E> {
  return pendingVersions[edit.version] as unknown as PendingVersionTraits<E>;
}
