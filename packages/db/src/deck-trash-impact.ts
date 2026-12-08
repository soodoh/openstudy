import { planTrashChange } from "@openstudy/domain";
import type { OpenStudyDatabase } from "./client";
import { sqliteTrashRows } from "./trash-rows";

/** What `deck.trash` would do to a Deck's subtree right now. */
export interface DeckTrashImpact {
  /**
   * The subtree's active Decks, root first: the ones that move to Trash. Descendants already
   * in Trash are left as they are, keeping their own Trash time (ADR-0005).
   */
  readonly deckIds: readonly string[];
  /** Active Cards whose Home Deck is in the subtree. */
  readonly cardIds: readonly string[];
  /** Active Notes left without an active Card once those Cards move (ADR-0005). */
  readonly noteIds: readonly string[];
  /** The subtree is or contains the Collection's Default Deck, so it cannot be trashed. */
  readonly containsDefaultDeck: boolean;
}

/**
 * The `trash_deck` plan of the Trash planner, without writing. `deck.trash` and the offline
 * overlay apply exactly this plan, so a preview built from it cannot drift from either.
 */
export function computeDeckTrashImpact(
  connection: OpenStudyDatabase,
  collectionId: string,
  deckId: string,
): DeckTrashImpact {
  const plan = planTrashChange(
    sqliteTrashRows({ connection, collectionId }),
    { kind: "trash_deck", id: deckId },
    0,
  );
  if (!plan.ok) {
    return {
      deckIds: [],
      cardIds: [],
      noteIds: [],
      containsDefaultDeck: plan.refusal.reason === "default_deck",
    };
  }
  const { decks, cards, notes } = plan.patch;
  return {
    deckIds: decks.map(({ id }) => id),
    cardIds: cards.map(({ id }) => id),
    noteIds: notes.map(({ id }) => id),
    containsDefaultDeck: false,
  };
}
