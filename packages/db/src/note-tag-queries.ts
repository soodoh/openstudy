import { asc, eq } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import { noteTags, tags } from "./schema";

export function loadCollectionTagNamesByNoteId(
  connection: OpenStudyDatabase,
  collectionId: string,
): ReadonlyMap<string, readonly string[]> {
  const rows = connection.db
    .select({ noteId: noteTags.noteId, name: tags.name })
    .from(noteTags)
    .innerJoin(tags, eq(noteTags.tagId, tags.id))
    .where(eq(noteTags.collectionId, collectionId))
    .orderBy(asc(tags.nameNormalized))
    .all();
  const byNoteId = new Map<string, string[]>();
  for (const { noteId, name } of rows) {
    const names = byNoteId.get(noteId);
    if (names) names.push(name);
    else byNoteId.set(noteId, [name]);
  }
  return byNoteId;
}
