import {
  type CollectionCursor,
  type CollectionSnapshot,
  isSupportedPendingChange,
  OFFLINE_TRASH_VERSION,
  type OfflineTrashChange,
  type PendingTrashChange,
} from "@openstudy/domain";
import { applyOfflineTrashChange } from "../offline-trash";
import {
  always,
  conflict,
  footprint,
  pendingCheckpoint,
  sendDependencies,
  text,
  unverifiedChange,
} from "./shared";
import type { DeckWrite, PendingEdit, PendingKind } from "./types";

/** A new Trash change saved against `cursor`; null when it cannot be saved. */
export function buildTrashChange(
  cursor: CollectionCursor,
  change: OfflineTrashChange,
  operationId?: string,
): PendingTrashChange | null {
  const checkpoint = pendingCheckpoint(cursor, operationId);
  if (!checkpoint) return null;
  const edit: PendingTrashChange = {
    version: OFFLINE_TRASH_VERSION,
    ...checkpoint,
    command: { type: "trash.offline_change", payload: { change, dependsOn: [] } },
  };
  return isSupportedPendingChange(edit) ? edit : null;
}

const labels = {
  trash_card: "Move Card to Trash",
  trash_deck: "Move Deck to Trash",
  restore_note: "Restore Note",
  restore_card: "Restore Card",
  restore_deck: "Restore Deck",
} satisfies Record<OfflineTrashChange["kind"], string>;

const attempts = {
  trash_card: "Move this Card to Trash.",
  trash_deck: "Move this Deck, its subdecks, and their Cards to Trash.",
  restore_note: "Restore this Note and its Cards from Trash.",
  restore_card: "Restore this Card from Trash.",
  restore_deck: "Restore this Deck, its subdecks, and their Cards from Trash.",
} satisfies Record<OfflineTrashChange["kind"], string>;

/** The row kind a Trash change targets. */
const trashTargetLabel = {
  trash_card: "Card",
  trash_deck: "Deck",
  restore_note: "Note",
  restore_card: "Card",
  restore_deck: "Deck",
} as const satisfies Record<OfflineTrashChange["kind"], string>;

function trashTarget(snapshot: CollectionSnapshot, change: OfflineTrashChange) {
  const rows: readonly { readonly id: string; readonly trashedAt: number | null }[] = {
    Card: snapshot.cards,
    Deck: snapshot.decks,
    Note: snapshot.notes,
  }[trashTargetLabel[change.kind]];
  return rows.find(({ id }) => id === change.id);
}

/** What a Trash change did to the Decks in its footprint. */
const deckEffect = {
  trash_card: "cards-moved",
  trash_deck: "trashed",
  restore_note: "cards-moved",
  restore_card: "cards-moved",
  restore_deck: "restored",
} as const satisfies Record<OfflineTrashChange["kind"], DeckWrite["effect"]>;

/** V6: move a Card or Deck to Trash, or restore a Note, Card, or Deck. */
export const trash: PendingKind<PendingEdit<typeof OFFLINE_TRASH_VERSION>> = {
  label: (edit) => labels[edit.command.payload.change.kind],
  projectsOnlyWhenClean: always,
  withDependencies: sendDependencies,
  // A purged target is gone from the canonical rows: never recreate it locally.
  project: (rows, { edit, authoredAt }) =>
    applyOfflineTrashChange(rows, edit.command.payload.change, authoredAt ?? 0)
      ? "applied"
      : "skipped",
  // The rows it read and wrote when saved (`localTrash`); an entry saved without them wrote
  // nothing this device can name.
  footprint({ edit, localTrash }) {
    const effect = deckEffect[edit.command.payload.change.kind];
    return footprint({
      notes: (localTrash?.noteIds ?? []).map((noteId) => ({ noteId, rows: true })),
      cards: (localTrash?.cardIds ?? []).map((cardId) => ({ cardId, effect: "trash" })),
      decks: (localTrash?.deckIds ?? []).map((deckId) => ({ deckId, effect })),
    });
  },
  unverifiedMessage: unverifiedChange,
  route: "change",
  recheck(snapshot, edit) {
    const { change } = edit.command.payload;
    // A purge is final, so this is a conflict to dismiss rather than work to retry.
    return trashTarget(snapshot, change)
      ? undefined
      : {
          kind: "conflict",
          message: `This ${trashTargetLabel[change.kind]} was permanently deleted on the Instance.`,
        };
  },
  describe: ({ edit }) => ({ attempt: text(attempts[edit.command.payload.change.kind]) }),
  describeInstance(snapshot, { edit }) {
    const { change } = edit.command.payload;
    const label = trashTargetLabel[change.kind];
    const row = trashTarget(snapshot, change);
    if (!row) return text(`This ${label} was permanently deleted. It will not be recreated.`);
    return text(row.trashedAt === null ? `This ${label} is active.` : `This ${label} is in Trash.`);
  },
  rejection: (_edit, { code, error, currentRevision }) =>
    // Kept for resolution; a purged entity stays deleted once the pull removes it.
    code === "OFFLINE_TRASH_CONFLICT" && currentRevision !== undefined
      ? conflict(error ?? "The Instance could not apply this Trash change.", currentRevision)
      : undefined,
};
