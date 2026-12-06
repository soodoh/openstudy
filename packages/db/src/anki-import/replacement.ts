import { DEFAULT_DECK_NAME, DEFAULT_DECK_PRESET_NAME } from "@openstudy/domain";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { detachCardHistory } from "../detach-card-history";
import {
  cards,
  collectionSyncGenerations,
  deckPresets,
  decks,
  filteredDecks,
  notes,
  noteTypes,
  tags,
} from "../schema";
import { ensureUserCollectionSeeded } from "../seeding";

/** Only inside the version-checked import transaction. Leave Review provenance and receipts intact. */
export function clearReplacedStudyData(connection: OpenStudyDatabase, collectionId: string): void {
  const { db } = connection;
  const generation = crypto.randomUUID();
  db.insert(collectionSyncGenerations)
    .values({ collectionId, generation })
    .onConflictDoUpdate({ target: collectionSyncGenerations.collectionId, set: { generation } })
    .run();
  detachCardHistory(connection, collectionId);
  // Entity provenance cascades; removing Notes and Note Types also removes the media references.
  db.delete(cards).where(eq(cards.collectionId, collectionId)).run();
  db.delete(notes).where(eq(notes.collectionId, collectionId)).run();
  db.delete(noteTypes).where(eq(noteTypes.collectionId, collectionId)).run();
  db.delete(tags).where(eq(tags.collectionId, collectionId)).run();
  db.delete(filteredDecks).where(eq(filteredDecks.collectionId, collectionId)).run();
  // Break parent references before the bulk delete (the self-referencing FK uses RESTRICT).
  db.update(decks)
    .set({ parentDeckId: null })
    .where(and(eq(decks.collectionId, collectionId), isNotNull(decks.parentDeckId)))
    .run();
  db.delete(decks).where(eq(decks.collectionId, collectionId)).run();
  db.delete(deckPresets).where(eq(deckPresets.collectionId, collectionId)).run();
}

export function restoreReplacementDefaults(
  connection: OpenStudyDatabase,
  collectionId: string,
  actorUserId: string,
  now: number,
): void {
  // Keep imported defaults at their original paths/names instead of adding duplicates.
  connection.db
    .update(decks)
    .set({ isDefault: true })
    .where(
      and(
        eq(decks.collectionId, collectionId),
        isNull(decks.parentDeckId),
        sql`lower(${decks.name}) = ${DEFAULT_DECK_NAME.toLowerCase()}`,
      ),
    )
    .run();
  connection.db
    .update(deckPresets)
    .set({ isDefault: true })
    .where(
      and(
        eq(deckPresets.collectionId, collectionId),
        sql`lower(${deckPresets.name}) = ${DEFAULT_DECK_PRESET_NAME.toLowerCase()}`,
      ),
    )
    .run();
  ensureUserCollectionSeeded(connection, actorUserId, { now });
}
