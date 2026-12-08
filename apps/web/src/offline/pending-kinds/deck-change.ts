import {
  type CollectionCursor,
  type CollectionSnapshot,
  type Deck,
  isSupportedPendingChange,
  OFFLINE_DECK_CHANGE_VERSION,
  type OfflineDeckChange,
  type PendingDeckChange,
  resolveDeckPath,
} from "@openstudy/domain";
import { projectDeckChange, resolvedDeckChange } from "../deck-hierarchy";
import {
  always,
  conflict,
  footprint,
  held,
  pendingCheckpoint,
  sendDependencies,
  text,
} from "./shared";
import type { ChangeView, DeckWrite, PendingEdit, PendingFootprint, PendingKind } from "./types";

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

type DeckChangePayload = PendingDeckChange["command"]["payload"];

/** Every Deck's path, by ID. */
export function deckPathLookup(decks: readonly Deck[]): ReadonlyMap<string, string> {
  const byId = new Map(decks.map((deck) => [deck.id, deck]));
  return new Map(decks.map(({ id }) => [id, resolveDeckPath(id, byId)]));
}

function place(parentDeckId: string | null, deckPaths?: ReadonlyMap<string, string>): string {
  if (parentDeckId === null) return "the top level";
  return deckPaths?.get(parentDeckId) ?? "another Deck";
}

function attempted({ id, change }: DeckChangePayload, deckPaths?: ReadonlyMap<string, string>) {
  switch (change.kind) {
    case "create":
      return `Create “${change.name}” under ${place(change.parentDeckId, deckPaths)}.`;
    case "rename":
      return `Rename “${change.before}” to “${change.name}”.`;
    case "move":
      return `Move ${deckPaths?.get(id) ?? "this Deck"} from ${place(change.before, deckPaths)} to ${place(change.parentDeckId, deckPaths)}, with its subdecks.`;
    default: {
      const exhaustive: never = change;
      return exhaustive;
    }
  }
}

function instanceValue(
  { id, change }: DeckChangePayload,
  canonical: Pick<CollectionSnapshot, "decks">,
): ChangeView {
  const deckPaths = deckPathLookup(canonical.decks);
  const active = (deckId: string | null) =>
    deckId === null ||
    canonical.decks.some((deck) => deck.id === deckId && deck.trashedAt === null);
  if (change.kind === "create") {
    return active(change.parentDeckId)
      ? text(`Parent Deck: ${place(change.parentDeckId, deckPaths)}.`)
      : text("The parent Deck was deleted or moved to Trash.");
  }
  const deck = canonical.decks.find((row) => row.id === id && row.trashedAt === null);
  if (!deck) return text("This Deck was deleted or moved to Trash.");
  return change.kind === "rename"
    ? text(`Named “${deck.name}”.`)
    : text(`Currently at “${deckPaths.get(id)}”.`);
}

/** The Deck a change wrote, and the parents it joined or left. */
function deckFootprint({ id, change }: DeckChangePayload): PendingFootprint {
  const joinedOrLeft = (deckId: string | null): DeckWrite[] =>
    deckId === null ? [] : [{ deckId, effect: "children" }];
  switch (change.kind) {
    case "create":
      return footprint({
        decks: [
          { deckId: id, effect: "created", parentDeckId: change.parentDeckId },
          ...joinedOrLeft(change.parentDeckId),
        ],
        // A new Deck takes its Deck Preset.
        settings: { reads: [`preset:${change.presetId}#`], writes: [] },
      });
    case "rename":
      return footprint({ decks: [{ deckId: id, effect: "renamed" }] });
    case "move":
      return footprint({
        decks: [
          { deckId: id, effect: "moved", parentDeckId: change.parentDeckId },
          ...joinedOrLeft(change.parentDeckId),
          ...joinedOrLeft(change.before),
        ],
      });
    default: {
      const exhaustive: never = change;
      return exhaustive;
    }
  }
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
  footprint: ({ edit }) => deckFootprint(edit.command.payload),
  describe: ({ edit }) => ({
    attempt: { shape: "deck", text: (deckPaths) => attempted(edit.command.payload, deckPaths) },
  }),
  describeInstance: (snapshot, { edit }) => instanceValue(edit.command.payload, snapshot),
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
