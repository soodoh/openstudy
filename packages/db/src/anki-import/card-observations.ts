import { and, eq, inArray } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { parseJsonSafe } from "../row-mappers";
import { ankiNoteProvenance, cards } from "../schema";

export function parseObservedCardGenerationKeys(json: string | null): Set<string> | null {
  const value = parseJsonSafe<unknown>(json, null);
  return Array.isArray(value) && value.every((key) => typeof key === "string")
    ? new Set(value)
    : null;
}

export function recordPurgedAnkiCardGenerationKeys(
  { db }: OpenStudyDatabase,
  collectionId: string,
  cardIds: string[],
): void {
  const byGuid = new Map<string, Set<string>>();
  const purged = db
    .select({
      guid: ankiNoteProvenance.guid,
      observed: ankiNoteProvenance.observedCardGenerationKeysJson,
      generationKey: cards.generationKey,
    })
    .from(cards)
    .innerJoin(
      ankiNoteProvenance,
      and(
        eq(ankiNoteProvenance.collectionId, cards.collectionId),
        eq(ankiNoteProvenance.noteId, cards.noteId),
      ),
    )
    .where(and(eq(cards.collectionId, collectionId), inArray(cards.id, cardIds)))
    .all();
  for (const { guid, observed, generationKey } of purged) {
    const keys = byGuid.get(guid) ?? parseObservedCardGenerationKeys(observed);
    if (!keys) continue;
    keys.add(generationKey);
    byGuid.set(guid, keys);
  }
  for (const [guid, keys] of byGuid) {
    db.update(ankiNoteProvenance)
      .set({ observedCardGenerationKeysJson: JSON.stringify([...keys]) })
      .where(
        and(eq(ankiNoteProvenance.collectionId, collectionId), eq(ankiNoteProvenance.guid, guid)),
      )
      .run();
  }
}
