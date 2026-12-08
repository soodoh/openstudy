import {
  applyTrashPatchToMaps,
  type Card,
  type Deck,
  type Note,
  planTrashChange,
  type TrashChange,
  type TrashFootprint,
  trashChangeTarget,
  trashRowsFromMaps,
} from "@openstudy/domain";

/**
 * Rows an offline Trash change wrote on this device, plus the rows it read to decide them (the
 * whole subtree for Deck changes, and the Notes and Home Decks of the Cards it moved). Saved as
 * `localTrash`; the Trash kind's footprint names them, so later local changes to any of them
 * depend on it.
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
