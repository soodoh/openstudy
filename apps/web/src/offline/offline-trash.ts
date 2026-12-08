import {
  applyTrashPatchToMaps,
  type Card,
  type Deck,
  type Note,
  OFFLINE_DECK_CHANGE_VERSION,
  OFFLINE_MEDIA_UPLOAD_VERSION,
  OFFLINE_NOTE_AUTHOR_VERSION,
  OFFLINE_NOTE_CHANGE_VERSION,
  OFFLINE_NOTE_EDIT_VERSION,
  OFFLINE_RATING_VERSION,
  OFFLINE_REVIEW_UNDO_VERSION,
  OFFLINE_STUDY_SETTINGS_VERSION,
  OFFLINE_TRASH_VERSION,
  planTrashChange,
  type TrashChange,
  type TrashFootprint,
  trashChangeTarget,
  trashRowsFromMaps,
} from "@openstudy/domain";
import { studySettingsDeckIds } from "./study-settings";
import type { OfflinePendingChange } from "./sync-ledger";

/**
 * Rows an offline Trash change wrote on this device, plus the rows it read to decide them (the
 * whole subtree for Deck changes, and the Notes and Home Decks of the Cards it moved). Later
 * local changes to any of them depend on it.
 */
export type OfflineTrashImpact = TrashFootprint;

export interface OfflineTrashRows {
  readonly notes: Map<string, Note>;
  readonly cards: Map<string, Card>;
  readonly decks: Map<string, Deck>;
}

const NO_IMPACT: OfflineTrashImpact = { deckIds: [], noteIds: [], cardIds: [] };

/**
 * Applies the Instance's Trash planner (`planTrashChange`, ADR-0005) to the local rows, so the
 * overlay shows the same coupled Deck, Note, and Card states. Returns null when the change
 * cannot apply, for example because the target was permanently deleted; nothing is written
 * then. A target already in the requested state (a canonical pull can arrive before the
 * receipt) is an empty impact.
 */
export function applyOfflineTrashChange(
  rows: OfflineTrashRows,
  change: TrashChange,
  now: number,
): OfflineTrashImpact | null {
  const source = trashRowsFromMaps(rows);
  switch (trashChangeTarget(source, change)) {
    case "missing":
    case "orphan":
      return null;
    case "settled":
      return NO_IMPACT;
    case "ready":
      break;
  }
  const plan = planTrashChange(source, change, now);
  if (!plan.ok) return null;
  applyTrashPatchToMaps(rows, plan.patch);
  return plan.patch.footprint;
}

function intersects(left: readonly string[] | undefined, right: ReadonlySet<string>): boolean {
  return Boolean(left?.some((id) => right.has(id)));
}

/** A Trash change depends on every earlier local change to the rows it affects. */
export function trashChangeDependencies(
  pending: readonly OfflinePendingChange[],
  impact: OfflineTrashImpact,
): string[] {
  const decks = new Set(impact.deckIds);
  const notes = new Set(impact.noteIds);
  const cards = new Set(impact.cardIds);
  return pending
    .filter(({ edit, localRating, localUndo, localTrash }) => {
      switch (edit.version) {
        case OFFLINE_NOTE_EDIT_VERSION:
        case OFFLINE_NOTE_CHANGE_VERSION:
        case OFFLINE_NOTE_AUTHOR_VERSION:
          return notes.has(edit.command.payload.id);
        case OFFLINE_RATING_VERSION:
          return (
            cards.has(edit.command.payload.cardId) ||
            (localRating !== undefined && notes.has(localRating.noteId))
          );
        case OFFLINE_REVIEW_UNDO_VERSION:
          return localUndo !== undefined && notes.has(localUndo.noteId);
        case OFFLINE_TRASH_VERSION:
          return (
            intersects(localTrash?.deckIds, decks) ||
            intersects(localTrash?.noteIds, notes) ||
            intersects(localTrash?.cardIds, cards)
          );
        // A Deck this device created, renamed, or moved (or the parent it left or joined).
        case OFFLINE_DECK_CHANGE_VERSION: {
          const { id, change } = edit.command.payload;
          return (
            decks.has(id) ||
            (change.kind !== "rename" &&
              change.parentDeckId !== null &&
              decks.has(change.parentDeckId)) ||
            (change.kind === "move" && change.before !== null && decks.has(change.before))
          );
        }
        // Settings written to a Deck are a change the Instance checks before Trash.
        case OFFLINE_STUDY_SETTINGS_VERSION:
          return studySettingsDeckIds(edit.command.payload.change).some((id) => decks.has(id));
        case OFFLINE_MEDIA_UPLOAD_VERSION:
          // A new Media Asset changes no Deck, Note, or Card.
          return false;
        default: {
          const exhaustive: never = edit;
          return exhaustive;
        }
      }
    })
    .map(({ id }) => id);
}
