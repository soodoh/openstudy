import { and, eq, inArray, isNotNull, isNull, lte } from "drizzle-orm";
import { recordPurgedAnkiCardGenerationKeys } from "../anki-import/card-observations";
import { detachCardHistory } from "../detach-card-history";
import { cards, cardTemplates, decks, notes } from "../schema";
import {
  type CommandExecutionContext,
  CommandExecutionError,
  type CommandHandlerMap,
  collectDeckSubtreeIds,
} from "./shared";

interface PurgeTargets {
  readonly noteIds: readonly string[];
  readonly cardIds: readonly string[];
  readonly deckIds: readonly string[];
}

/**
 * Permanently purges trashed Notes, Cards, and Decks in strict FK-safe order while
 * detaching `reviews.cardId` and `attempts.cardId` (`NULL`) so lifetime Review & Attempt
 * history is preserved permanently (ADR-0004, ADR-0005).
 */
function purgeTrashedEntities(ctx: CommandExecutionContext, targets: PurgeTargets): string[] {
  const { connection, collectionId, now } = ctx;

  const requestedNoteIds = [...new Set(targets.noteIds)];
  const requestedCardIds = [...new Set(targets.cardIds)];
  const requestedDeckIds = [...new Set(targets.deckIds)];

  // 1. Validate & expand Decks (all requested Decks and their descendants must be trashed)
  const deckIdsToDelete = new Set<string>();
  if (requestedDeckIds.length > 0) {
    const foundDecks = connection.db
      .select({ id: decks.id, trashedAt: decks.trashedAt })
      .from(decks)
      .where(and(eq(decks.collectionId, collectionId), inArray(decks.id, requestedDeckIds)))
      .all();

    if (foundDecks.length !== requestedDeckIds.length) {
      throw new CommandExecutionError(
        "ENTITY_NOT_FOUND",
        "One or more Decks requested for permanent purge were not found.",
      );
    }

    for (const deck of foundDecks) {
      if (deck.trashedAt === null) {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          `Cannot permanently purge active Deck "${deck.id}". Move it to Trash first.`,
        );
      }
      for (const subtreeId of collectDeckSubtreeIds(ctx, deck.id)) {
        deckIdsToDelete.add(subtreeId);
      }
    }

    // Verify no active descendant Deck exists inside the purge set
    const expandedDeckIds = [...deckIdsToDelete];
    const activeDescendant = connection.db
      .select({ id: decks.id })
      .from(decks)
      .where(
        and(
          eq(decks.collectionId, collectionId),
          inArray(decks.id, expandedDeckIds),
          isNull(decks.trashedAt),
        ),
      )
      .get();
    if (activeDescendant) {
      throw new CommandExecutionError(
        "INVARIANT_VIOLATION",
        `Cannot permanently purge Deck subtree containing active Deck "${activeDescendant.id}".`,
      );
    }
  }

  // 2. Validate requested Notes (must exist & be trashed)
  const noteIdsToDelete = new Set<string>();
  if (requestedNoteIds.length > 0) {
    const foundNotes = connection.db
      .select({ id: notes.id, trashedAt: notes.trashedAt })
      .from(notes)
      .where(and(eq(notes.collectionId, collectionId), inArray(notes.id, requestedNoteIds)))
      .all();

    if (foundNotes.length !== requestedNoteIds.length) {
      throw new CommandExecutionError(
        "ENTITY_NOT_FOUND",
        "One or more Notes requested for permanent purge were not found.",
      );
    }

    for (const note of foundNotes) {
      if (note.trashedAt === null) {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          `Cannot permanently purge active Note "${note.id}". Move it to Trash first.`,
        );
      }
      noteIdsToDelete.add(note.id);
    }
  }

  // 3. Validate requested Cards (must exist & be trashed)
  const cardIdsToDelete = new Set<string>();
  if (requestedCardIds.length > 0) {
    const foundCards = connection.db
      .select({ id: cards.id, trashedAt: cards.trashedAt })
      .from(cards)
      .where(and(eq(cards.collectionId, collectionId), inArray(cards.id, requestedCardIds)))
      .all();

    if (foundCards.length !== requestedCardIds.length) {
      throw new CommandExecutionError(
        "ENTITY_NOT_FOUND",
        "One or more Cards requested for permanent purge were not found.",
      );
    }

    for (const card of foundCards) {
      if (card.trashedAt === null) {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          `Cannot permanently purge active Card "${card.id}". Move it to Trash first.`,
        );
      }
      cardIdsToDelete.add(card.id);
    }
  }

  // 4. Collect all Cards belonging to purged Notes and purged Decks
  const candidateEmptyTrashedNoteIds = new Set<string>();

  if (noteIdsToDelete.size > 0) {
    const cardsOfNotes = connection.db
      .select({ id: cards.id })
      .from(cards)
      .where(and(eq(cards.collectionId, collectionId), inArray(cards.noteId, [...noteIdsToDelete])))
      .all();
    for (const card of cardsOfNotes) {
      cardIdsToDelete.add(card.id);
    }
  }

  if (deckIdsToDelete.size > 0) {
    const cardsInDecks = connection.db
      .select({ id: cards.id, noteId: cards.noteId, trashedAt: cards.trashedAt })
      .from(cards)
      .where(and(eq(cards.collectionId, collectionId), inArray(cards.deckId, [...deckIdsToDelete])))
      .all();
    for (const card of cardsInDecks) {
      if (card.trashedAt === null) {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          `Cannot permanently purge Deck containing active Card "${card.id}".`,
        );
      }
      cardIdsToDelete.add(card.id);
      candidateEmptyTrashedNoteIds.add(card.noteId);
    }
  }

  const finalCardIds = [...cardIdsToDelete];
  const finalDeckIds = [...deckIdsToDelete];

  // 5. Detach Reviews & Attempts BEFORE deleting Cards (ADR-0004)
  if (finalCardIds.length > 0) {
    detachCardHistory(connection, collectionId, finalCardIds);

    // 6. Remember purged Siblings before the Card and its binding disappear.
    recordPurgedAnkiCardGenerationKeys(connection, collectionId, finalCardIds);
    connection.db
      .delete(cards)
      .where(and(eq(cards.collectionId, collectionId), inArray(cards.id, finalCardIds)))
      .run();
  }

  // 7. Clean up trashed Notes that now have zero remaining Cards after Deck purge
  for (const candidateNoteId of candidateEmptyTrashedNoteIds) {
    if (noteIdsToDelete.has(candidateNoteId)) {
      continue;
    }
    const noteRow = connection.db
      .select({ id: notes.id, trashedAt: notes.trashedAt })
      .from(notes)
      .where(and(eq(notes.collectionId, collectionId), eq(notes.id, candidateNoteId)))
      .get();
    if (!noteRow || noteRow.trashedAt === null) {
      continue;
    }
    const remainingCard = connection.db
      .select({ id: cards.id })
      .from(cards)
      .where(and(eq(cards.collectionId, collectionId), eq(cards.noteId, candidateNoteId)))
      .get();
    if (!remainingCard) {
      noteIdsToDelete.add(candidateNoteId);
    }
  }

  const finalNoteIds = [...noteIdsToDelete];
  if (finalNoteIds.length > 0) {
    connection.db
      .delete(notes)
      .where(and(eq(notes.collectionId, collectionId), inArray(notes.id, finalNoteIds)))
      .run();
  }

  // 8. Clear template deckOverrideId & deck parentDeckId FKs, then delete Decks
  if (finalDeckIds.length > 0) {
    connection.db
      .update(cardTemplates)
      .set({ deckOverrideId: null, updatedAt: now })
      .where(
        and(
          eq(cardTemplates.collectionId, collectionId),
          inArray(cardTemplates.deckOverrideId, finalDeckIds),
        ),
      )
      .run();

    // Detach self-referencing parent_deck_id FK cleanly before deleting arbitrary subtree depth
    connection.db
      .update(decks)
      .set({ parentDeckId: null, updatedAt: now })
      .where(and(eq(decks.collectionId, collectionId), inArray(decks.parentDeckId, finalDeckIds)))
      .run();

    connection.db
      .delete(decks)
      .where(and(eq(decks.collectionId, collectionId), inArray(decks.id, finalDeckIds)))
      .run();
  }

  // Deck purges also change Note Type templates; this slice cannot represent those deltas.
  if (finalDeckIds.length === 0) {
    ctx.recordReplicaChanges({ noteIds: finalNoteIds, cardIds: finalCardIds, tagIds: [] });
  }
  return [...finalDeckIds, ...finalNoteIds, ...finalCardIds];
}

export const trashCommandHandlers: CommandHandlerMap<
  "card.trash" | "card.restore" | "trash.purge_items" | "trash.empty"
> = {
  "card.trash"({ connection, collectionId, now, recordReplicaChanges }, payload) {
    const { id } = payload;
    const target = connection.db
      .select({ id: cards.id, trashedAt: cards.trashedAt })
      .from(cards)
      .where(and(eq(cards.collectionId, collectionId), eq(cards.id, id)))
      .get();
    if (!target) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Card "${id}" not found.`);
    }

    if (target.trashedAt === null) {
      connection.db
        .update(cards)
        .set({ trashedAt: now, trashReason: "manual", updatedAt: now })
        .where(and(eq(cards.collectionId, collectionId), eq(cards.id, id)))
        .run();
    }
    recordReplicaChanges({ cardIds: target.trashedAt === null ? [id] : [] });

    return [id];
  },

  "card.restore"({ connection, collectionId, now, recordReplicaChanges }, payload) {
    const { id, targetDeckId } = payload;
    const target = connection.db
      .select({
        id: cards.id,
        noteId: cards.noteId,
        deckId: cards.deckId,
        trashedAt: cards.trashedAt,
        trashReason: cards.trashReason,
      })
      .from(cards)
      .where(and(eq(cards.collectionId, collectionId), eq(cards.id, id)))
      .get();
    if (!target) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Card "${id}" not found.`);
    }

    if (target.trashReason === "orphan") {
      throw new CommandExecutionError(
        "INVARIANT_VIOLATION",
        "Orphaned Cards cannot be directly restored; edit the parent Note to restore the generating trigger.",
      );
    }

    const originalDeck = connection.db
      .select({ id: decks.id, trashedAt: decks.trashedAt })
      .from(decks)
      .where(and(eq(decks.collectionId, collectionId), eq(decks.id, target.deckId)))
      .get();

    let nextDeckId = target.deckId;
    if (!originalDeck || originalDeck.trashedAt !== null) {
      if (!targetDeckId) {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          "Original Home Deck is still in Trash. Provide an active targetDeckId or restore the Deck first.",
        );
      }
      const fallbackDeck = connection.db
        .select({ id: decks.id, trashedAt: decks.trashedAt })
        .from(decks)
        .where(and(eq(decks.collectionId, collectionId), eq(decks.id, targetDeckId)))
        .get();
      if (!fallbackDeck || fallbackDeck.trashedAt !== null) {
        throw new CommandExecutionError(
          "ENTITY_NOT_FOUND",
          `Active target Home Deck "${targetDeckId}" not found in Collection.`,
        );
      }
      nextDeckId = fallbackDeck.id;
    } else if (targetDeckId !== undefined) {
      const explicitDeck = connection.db
        .select({ id: decks.id, trashedAt: decks.trashedAt })
        .from(decks)
        .where(and(eq(decks.collectionId, collectionId), eq(decks.id, targetDeckId)))
        .get();
      if (!explicitDeck || explicitDeck.trashedAt !== null) {
        throw new CommandExecutionError(
          "ENTITY_NOT_FOUND",
          `Active target Home Deck "${targetDeckId}" not found in Collection.`,
        );
      }
    }

    connection.db
      .update(cards)
      .set({ trashedAt: null, trashReason: null, deckId: nextDeckId, updatedAt: now })
      .where(and(eq(cards.collectionId, collectionId), eq(cards.id, id)))
      .run();

    // Ensure parent Note is active when a Card is restored
    const restoredNote = connection.db
      .update(notes)
      .set({ trashedAt: null, updatedAt: now })
      .where(
        and(
          eq(notes.collectionId, collectionId),
          eq(notes.id, target.noteId),
          isNotNull(notes.trashedAt),
        ),
      )
      .returning({ id: notes.id })
      .get();
    recordReplicaChanges({ cardIds: [id], noteIds: restoredNote ? [restoredNote.id] : [] });

    return [id];
  },

  "trash.purge_items"(ctx, payload) {
    return purgeTrashedEntities(ctx, {
      noteIds: payload.noteIds ?? [],
      cardIds: payload.cardIds ?? [],
      deckIds: payload.deckIds ?? [],
    });
  },

  "trash.empty"(ctx, payload) {
    const { connection, collectionId } = ctx;
    const cutoff = payload.olderThanOrEqualTo;

    const expiredDecks = connection.db
      .select({ id: decks.id })
      .from(decks)
      .where(
        cutoff !== undefined
          ? and(
              eq(decks.collectionId, collectionId),
              isNotNull(decks.trashedAt),
              lte(decks.trashedAt, cutoff),
            )
          : and(eq(decks.collectionId, collectionId), isNotNull(decks.trashedAt)),
      )
      .all();

    const expiredNotes = connection.db
      .select({ id: notes.id })
      .from(notes)
      .where(
        cutoff !== undefined
          ? and(
              eq(notes.collectionId, collectionId),
              isNotNull(notes.trashedAt),
              lte(notes.trashedAt, cutoff),
            )
          : and(eq(notes.collectionId, collectionId), isNotNull(notes.trashedAt)),
      )
      .all();

    const expiredCards = connection.db
      .select({ id: cards.id })
      .from(cards)
      .where(
        cutoff !== undefined
          ? and(
              eq(cards.collectionId, collectionId),
              isNotNull(cards.trashedAt),
              lte(cards.trashedAt, cutoff),
            )
          : and(eq(cards.collectionId, collectionId), isNotNull(cards.trashedAt)),
      )
      .all();

    if (expiredDecks.length === 0 && expiredNotes.length === 0 && expiredCards.length === 0) {
      return [];
    }

    return purgeTrashedEntities(ctx, {
      deckIds: expiredDecks.map((d) => d.id),
      noteIds: expiredNotes.map((n) => n.id),
      cardIds: expiredCards.map((c) => c.id),
    });
  },
};
