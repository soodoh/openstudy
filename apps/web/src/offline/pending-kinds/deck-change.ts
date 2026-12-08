import type { OFFLINE_DECK_CHANGE_VERSION, OfflineDeckChange } from "@openstudy/domain";
import { projectDeckChange } from "../deck-hierarchy";
import { always, conflict, held, sendDependencies } from "./shared";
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
  project: ({ decks }, { edit, authoredAt }) =>
    projectDeckChange(decks, edit, authoredAt ?? 0) ? "applied" : "skipped",
  unverifiedMessage:
    "The Instance cannot verify whether this Deck change ran or can be safely replayed. It remains on this device.",
  route: "change",
  rejection(_edit, { code, error, currentRevision }) {
    if (code === "OFFLINE_DECK_CONFLICT" && currentRevision !== undefined)
      return conflict(
        `${error ?? "This Deck changed on the Instance."} The whole Deck change was kept for resolution.`,
        currentRevision,
      );
    if (code === "ENTITY_ALREADY_EXISTS")
      return held(
        "A Deck with this ID already exists, but the Instance could not verify this change's receipt.",
      );
    return undefined;
  },
};
