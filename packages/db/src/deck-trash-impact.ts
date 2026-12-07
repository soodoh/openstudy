import { and, asc, eq, inArray, isNull, notExists, notInArray } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import { collectDeckSubtreeIds } from "./commands/shared";
import { cards, decks, notes } from "./schema";

/** What `deck.trash` would do to a Deck's subtree right now. */
export interface DeckTrashImpact {
  /** Every Deck in the subtree, root first, including descendants already in Trash. */
  readonly subtreeDeckIds: readonly string[];
  /** The subtree's active Decks: the ones that move to Trash. */
  readonly deckIds: readonly string[];
  /** Active Cards whose Home Deck is in the subtree. */
  readonly cardIds: readonly string[];
  /** Active Notes left without an active Card once those Cards move (ADR-0005). */
  readonly noteIds: readonly string[];
  /** The subtree is or contains the Collection's Default Deck, so it cannot be trashed. */
  readonly containsDefaultDeck: boolean;
}

/**
 * Computes the records `deck.trash` moves to Trash, without writing. `deck.trash` applies
 * exactly this impact, so a preview built from it cannot drift from the command.
 */
export function computeDeckTrashImpact(
  connection: OpenStudyDatabase,
  collectionId: string,
  deckId: string,
): DeckTrashImpact {
  const subtreeDeckIds = collectDeckSubtreeIds({ connection, collectionId }, deckId);
  const subtreeDecks = connection.db
    .select({ id: decks.id, isDefault: decks.isDefault, trashedAt: decks.trashedAt })
    .from(decks)
    .where(and(eq(decks.collectionId, collectionId), inArray(decks.id, subtreeDeckIds)))
    .all();
  const activeDeckIds = new Set(
    subtreeDecks.filter((deck) => deck.trashedAt === null).map((deck) => deck.id),
  );

  const movedCards = connection.db
    .select({ id: cards.id, noteId: cards.noteId })
    .from(cards)
    .where(
      and(
        eq(cards.collectionId, collectionId),
        inArray(cards.deckId, subtreeDeckIds),
        isNull(cards.trashedAt),
      ),
    )
    .orderBy(asc(cards.createdAt), asc(cards.id))
    .all();

  const candidateNoteIds = [...new Set(movedCards.map((card) => card.noteId))];
  const noteIds =
    candidateNoteIds.length === 0
      ? []
      : connection.db
          .select({ id: notes.id })
          .from(notes)
          .where(
            and(
              eq(notes.collectionId, collectionId),
              inArray(notes.id, candidateNoteIds),
              isNull(notes.trashedAt),
              notExists(
                connection.db
                  .select({ id: cards.id })
                  .from(cards)
                  .where(
                    and(
                      eq(cards.collectionId, collectionId),
                      eq(cards.noteId, notes.id),
                      isNull(cards.trashedAt),
                      notInArray(cards.deckId, subtreeDeckIds),
                    ),
                  ),
              ),
            ),
          )
          .orderBy(asc(notes.createdAt), asc(notes.id))
          .all()
          .map((note) => note.id);

  return {
    subtreeDeckIds,
    deckIds: subtreeDeckIds.filter((id) => activeDeckIds.has(id)),
    cardIds: movedCards.map((card) => card.id),
    noteIds,
    containsDefaultDeck: subtreeDecks.some((deck) => deck.isDefault),
  };
}
