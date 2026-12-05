import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import { attempts, cards, reviews } from "./schema";

export function detachCardHistory(
  { db }: OpenStudyDatabase,
  collectionId: string,
  cardIds?: string[],
): void {
  // Keep the original native identity for Anki round trips without changing the
  // nullable live link or the Undo and analytics snapshots.
  const originNote = db
    .select({ noteId: cards.noteId })
    .from(cards)
    .where(and(eq(cards.collectionId, reviews.collectionId), eq(cards.id, reviews.cardId)));
  db.update(reviews)
    .set({
      cardId: null,
      detachedCardId: sql`${reviews.cardId}`,
      detachedNoteId: sql`(${originNote})`,
    })
    .where(
      and(
        eq(reviews.collectionId, collectionId),
        isNotNull(reviews.cardId),
        cardIds && inArray(reviews.cardId, cardIds),
      ),
    )
    .run();
  db.update(attempts)
    .set({ cardId: null })
    .where(
      and(
        eq(attempts.collectionId, collectionId),
        isNotNull(attempts.cardId),
        cardIds && inArray(attempts.cardId, cardIds),
      ),
    )
    .run();
}
