import type { OFFLINE_TRASH_VERSION, OfflineTrashChange } from "@openstudy/domain";
import { always, sendDependencies, unverifiedChange } from "./shared";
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
  unverifiedMessage: unverifiedChange,
  route: "change",
};
