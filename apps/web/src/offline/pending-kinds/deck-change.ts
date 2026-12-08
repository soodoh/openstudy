import type { OFFLINE_DECK_CHANGE_VERSION, OfflineDeckChange } from "@openstudy/domain";
import { always, sendDependencies } from "./shared";
import type { PendingEdit, PendingKind } from "./types";

const labels = {
  create: "Create Deck",
  rename: "Rename Deck",
  move: "Move Deck",
} satisfies Record<OfflineDeckChange["kind"], string>;

/** V7: create, rename, or move a Deck. */
export const deckChange: PendingKind<PendingEdit<typeof OFFLINE_DECK_CHANGE_VERSION>> = {
  label: (edit) => labels[edit.command.payload.change.kind],
  // A Deck change shows whole or not at all, so its subtree never partially moves.
  projectsOnlyWhenClean: always,
  withDependencies: sendDependencies,
  unverifiedMessage:
    "The Instance cannot verify whether this Deck change ran or can be safely replayed. It remains on this device.",
  route: "change",
};
