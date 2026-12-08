import {
  type CollectionCursor,
  isSupportedPendingChange,
  OFFLINE_DECK_CHANGE_VERSION,
  type OfflineDeckChange,
  type PendingDeckChange,
} from "@openstudy/domain";
import { projectDeckChange, resolvedDeckChange } from "../deck-hierarchy";
import { always, conflict, held, pendingCheckpoint, sendDependencies } from "./shared";
import type { PendingEdit, PendingKind } from "./types";

const labels = {
  create: "Create Deck",
  rename: "Rename Deck",
  move: "Move Deck",
} satisfies Record<OfflineDeckChange["kind"], string>;

/** A new Deck change saved against `cursor`; null when it cannot be saved. */
export function buildDeckChange(
  cursor: CollectionCursor,
  id: string,
  change: OfflineDeckChange,
  operationId?: string,
): PendingDeckChange | null {
  const checkpoint = pendingCheckpoint(cursor, operationId);
  if (!checkpoint) return null;
  const edit: PendingDeckChange = {
    version: OFFLINE_DECK_CHANGE_VERSION,
    ...checkpoint,
    command: { type: "deck.offline_change", payload: { id, change, dependsOn: [] } },
  };
  return isSupportedPendingChange(edit) ? edit : null;
}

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
  rewrite(snapshot, entry, choice, operationId) {
    if (choice.kind !== "apply") return null;
    const { id, change } = entry.edit.command.payload;
    const resolved = resolvedDeckChange(snapshot, id, change);
    const edit = resolved && buildDeckChange(snapshot.cursor, id, resolved, operationId);
    // The proposed result is unchanged, so the overlay and dependents keep using it.
    return edit ? { ...entry, edit, problem: undefined } : null;
  },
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
