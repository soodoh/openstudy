import type { OFFLINE_TRASH_VERSION, OfflineTrashChange } from "@openstudy/domain";
import { applyOfflineTrashChange } from "../offline-trash";
import { always, conflict, sendDependencies, unverifiedChange } from "./shared";
import type { PendingEdit, PendingKind } from "./types";

const labels = {
  trash_card: "Move Card to Trash",
  trash_deck: "Move Deck to Trash",
  restore_note: "Restore Note",
  restore_card: "Restore Card",
  restore_deck: "Restore Deck",
} satisfies Record<OfflineTrashChange["kind"], string>;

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
  unverifiedMessage: unverifiedChange,
  route: "change",
  rejection: (_edit, { code, error, currentRevision }) =>
    // Kept for resolution; a purged entity stays deleted once the pull removes it.
    code === "OFFLINE_TRASH_CONFLICT" && currentRevision !== undefined
      ? conflict(error ?? "The Instance could not apply this Trash change.", currentRevision)
      : undefined,
};
