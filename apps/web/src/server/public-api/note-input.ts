import { sanitizeNoteFields } from "@openstudy/card-runtime";
import { findMissingNoteMediaAssetIds, type OpenStudyDatabase } from "@openstudy/db";
import { type NoteType, normalizeTag } from "@openstudy/domain";
import type { PublicApiValidationError } from "./problem";
import { memberPointer } from "./request-body";

/**
 * Validation shared by Note create (`notes.ts`) and Note patch (`notes-patch.ts`), so
 * the same `fields` and `tags` mistakes give the same `422` pointers and details.
 */

/** Note projection members no Note write accepts (a patch also refuses `noteTypeId`). */
export const NOTE_READ_ONLY_FIELDS = ["id", "cardIds", "createdAt", "updatedAt"] as const;

export const TAG_RULE = "Must be a Tag name; levels are separated by `::` and contain no spaces.";
export const UNKNOWN_FIELD = "Not a field of this Note's Note Type.";
export const MISSING_MEDIA = "References a Media Asset that is not in this Collection.";

/** The JSON Pointer of one Note field value, e.g. `/fields/Front`. */
export function fieldPointer(name: string): string {
  return `${memberPointer("fields")}${memberPointer(name)}`;
}

/** Reads a `fields` member: an object of string values keyed by field name. */
export function readFieldValues(
  value: unknown,
  errors: PublicApiValidationError[],
): Record<string, string> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    errors.push({
      pointer: memberPointer("fields"),
      detail: "Must be an object of field values keyed by field name.",
    });
    return undefined;
  }
  const fields: Record<string, string> = {};
  for (const [name, fieldValue] of Object.entries(value)) {
    if (typeof fieldValue === "string") fields[name] = fieldValue;
    else errors.push({ pointer: fieldPointer(name), detail: "Must be a string." });
  }
  return fields;
}

/** Reads a `tags` member: an array of valid Tag names. */
export function readTags(value: unknown, errors: PublicApiValidationError[]): string[] | undefined {
  if (!Array.isArray(value)) {
    errors.push({ pointer: memberPointer("tags"), detail: "Must be an array of Tag names." });
    return undefined;
  }
  const tags: string[] = [];
  value.forEach((tag: unknown, index) => {
    if (typeof tag === "string" && normalizeTag(tag) !== null) tags.push(tag);
    else errors.push({ pointer: `${memberPointer("tags")}/${index}`, detail: TAG_RULE });
  });
  return tags;
}

/** A `/fields/<name>` error for each name the Note Type does not have. */
export function unknownFieldErrors(
  noteType: Pick<NoteType, "fields">,
  names: readonly string[],
): PublicApiValidationError[] {
  const known = new Set(noteType.fields.map((field) => field.name));
  return names
    .filter((name) => !known.has(name))
    .map((name) => ({ pointer: fieldPointer(name), detail: UNKNOWN_FIELD }));
}

/**
 * A `/fields/<name>` error for each of the Note Type's fields in `fields` whose sanitized
 * value references a Media Asset not stored in the Collection (missing and
 * other-Collection assets are identical). With `previous` (an edit), only references the
 * write adds are checked, matching `note.create` and `note.update`.
 */
export function missingMediaErrors(
  database: OpenStudyDatabase,
  collectionId: string,
  noteType: NoteType,
  fields: Readonly<Record<string, string>>,
  previous?: { readonly noteType: NoteType; readonly fields: Readonly<Record<string, string>> },
): PublicApiValidationError[] {
  const known = new Set(noteType.fields.map((field) => field.name));
  const sanitized = sanitizeNoteFields(noteType, fields);
  return Object.keys(fields)
    .filter(
      (name) =>
        known.has(name) &&
        findMissingNoteMediaAssetIds(
          database,
          collectionId,
          noteType,
          { [name]: sanitized[name] ?? "" },
          previous,
        ).length > 0,
    )
    .map((name) => ({ pointer: fieldPointer(name), detail: MISSING_MEDIA }));
}
