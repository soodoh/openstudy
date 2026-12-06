import { and, asc, eq, inArray } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import { noteTags, tags } from "./schema";

export function loadCollectionTagNamesByNoteId(
  connection: OpenStudyDatabase,
  collectionId: string,
  noteIds?: readonly string[],
): ReadonlyMap<string, readonly string[]> {
  if (noteIds?.length === 0) return new Map();
  const rows = connection.db
    .select({ noteId: noteTags.noteId, name: tags.name })
    .from(noteTags)
    .innerJoin(tags, eq(noteTags.tagId, tags.id))
    .where(
      and(
        eq(noteTags.collectionId, collectionId),
        noteIds ? inArray(noteTags.noteId, noteIds) : undefined,
      ),
    )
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
