import { join, relative, resolve } from "node:path";
import {
  extractMediaAssetIdsFromNote,
  extractMediaAssetIdsFromNoteType,
} from "@openstudy/card-runtime";
import {
  isValidMediaAssetIdentifier,
  type MediaAsset,
  type NoteFieldDefinition,
  type NoteType,
} from "@openstudy/domain";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import { mapCardTemplateRow, mapMediaAssetRow, mapNoteTypeRow, parseJsonSafe } from "./row-mappers";
import { cardTemplates, mediaAssets, notes, noteTypes } from "./schema";

export const MEDIA_TEMP_DIRNAME = ".tmp";

export function resolveMediaTempDir(mediaDir: string): string {
  return join(resolve(mediaDir), MEDIA_TEMP_DIRNAME);
}

/**
 * Deterministically resolves the private, immutable local-volume path for a Collection-scoped
 * Media Asset while enforcing strict path-component validation against traversal.
 */
export function resolveMediaAssetFilePath(
  mediaDir: string,
  collectionId: string,
  mediaAssetId: string,
): string {
  if (!isValidMediaAssetIdentifier(collectionId)) {
    throw new Error(`Invalid Collection ID for Media Asset path: "${collectionId}".`);
  }
  if (!isValidMediaAssetIdentifier(mediaAssetId)) {
    throw new Error(`Invalid Media Asset ID for path: "${mediaAssetId}".`);
  }

  const baseDir = resolve(mediaDir);
  const fullPath = resolve(baseDir, collectionId, mediaAssetId);
  const rel = relative(baseDir, fullPath);
  if (!rel || rel.startsWith("..") || rel.includes("..")) {
    throw new Error("Resolved Media Asset path escapes private media directory.");
  }
  return fullPath;
}

export function getMediaAssetById(
  connection: OpenStudyDatabase,
  collectionId: string,
  mediaAssetId: string,
): MediaAsset | null {
  const row = connection.db
    .select()
    .from(mediaAssets)
    .where(and(eq(mediaAssets.collectionId, collectionId), eq(mediaAssets.id, mediaAssetId)))
    .get();
  return row ? mapMediaAssetRow(row) : null;
}

/**
 * The Media Assets a Note's fields reference that are not stored in the Collection, for
 * write-time reference checks. With `previous` (the Note's current Note Type and fields),
 * only references the write adds are checked, so an edit never fails over one it keeps.
 */
export function findMissingNoteMediaAssetIds(
  connection: OpenStudyDatabase,
  collectionId: string,
  noteType: Pick<NoteType, "fields">,
  fields: Readonly<Record<string, string>>,
  previous?: {
    readonly noteType: Pick<NoteType, "fields">;
    readonly fields: Readonly<Record<string, string>>;
  },
): string[] {
  const before = new Set(
    previous ? extractMediaAssetIdsFromNote(previous.noteType, previous.fields) : [],
  );
  const added = extractMediaAssetIdsFromNote(noteType, fields).filter((id) => !before.has(id));
  if (!added.length) return [];
  const stored = new Set(
    connection.db
      .select({ id: mediaAssets.id })
      .from(mediaAssets)
      .where(and(eq(mediaAssets.collectionId, collectionId), inArray(mediaAssets.id, added)))
      .all()
      .map(({ id }) => id),
  );
  return added.filter((id) => !stored.has(id));
}

export function getMediaAssetsByIds(
  connection: OpenStudyDatabase,
  collectionId: string,
  mediaAssetIds: readonly string[],
): Map<string, MediaAsset> {
  const uniqueIds = [...new Set(mediaAssetIds.filter((id) => id.length > 0))];
  const map = new Map<string, MediaAsset>();
  if (uniqueIds.length === 0) {
    return map;
  }

  const rows = connection.db
    .select()
    .from(mediaAssets)
    .where(and(eq(mediaAssets.collectionId, collectionId), inArray(mediaAssets.id, uniqueIds)))
    .all();

  for (const row of rows) {
    map.set(row.id, mapMediaAssetRow(row));
  }
  return map;
}

export function listMediaAssets(connection: OpenStudyDatabase, collectionId: string): MediaAsset[] {
  const rows = connection.db
    .select()
    .from(mediaAssets)
    .where(eq(mediaAssets.collectionId, collectionId))
    .orderBy(desc(mediaAssets.createdAt), desc(mediaAssets.id))
    .all();
  return rows.map(mapMediaAssetRow);
}

/**
 * Checks whether a Media Asset is referenced by ANY active or trashed Note or ANY Note Type
 * (CSS or Card Templates) in the Collection using the single canonical `@openstudy/card-runtime`
 * reference extractor (ADR-0008, ADR-0011).
 */
export function isMediaAssetReferencedInCollection(
  connection: OpenStudyDatabase,
  collectionId: string,
  mediaAssetId: string,
): boolean {
  const noteTypeRows = connection.db
    .select()
    .from(noteTypes)
    .where(eq(noteTypes.collectionId, collectionId))
    .all();

  const templateRows = connection.db
    .select()
    .from(cardTemplates)
    .where(eq(cardTemplates.collectionId, collectionId))
    .all();

  const templatesByNoteTypeId = new Map<string, ReturnType<typeof mapCardTemplateRow>[]>();
  for (const row of templateRows) {
    const mapped = mapCardTemplateRow(row);
    const list = templatesByNoteTypeId.get(row.noteTypeId);
    if (list) {
      list.push(mapped);
    } else {
      templatesByNoteTypeId.set(row.noteTypeId, [mapped]);
    }
  }

  const fieldDefsByNoteTypeId = new Map<string, readonly NoteFieldDefinition[]>();
  for (const ntRow of noteTypeRows) {
    const nt = mapNoteTypeRow(ntRow, templatesByNoteTypeId.get(ntRow.id) ?? []);
    fieldDefsByNoteTypeId.set(nt.id, nt.fields);
    if (extractMediaAssetIdsFromNoteType(nt).includes(mediaAssetId)) {
      return true;
    }
  }

  // Scan ALL Notes in the Collection — BOTH active (trashed_at IS NULL) and trashed (trashed_at IS NOT NULL).
  const noteRows = connection.db
    .select({
      noteTypeId: notes.noteTypeId,
      fieldsJson: notes.fieldsJson,
    })
    .from(notes)
    .where(eq(notes.collectionId, collectionId))
    .all();

  for (const noteRow of noteRows) {
    if (!noteRow.fieldsJson.includes(mediaAssetId) && !noteRow.fieldsJson.includes("&#")) {
      continue;
    }
    const fields = parseJsonSafe<Record<string, string>>(noteRow.fieldsJson, {});
    const fieldDefs = fieldDefsByNoteTypeId.get(noteRow.noteTypeId) ?? [];
    if (extractMediaAssetIdsFromNote({ fields: fieldDefs }, fields).includes(mediaAssetId)) {
      return true;
    }
  }

  return false;
}
