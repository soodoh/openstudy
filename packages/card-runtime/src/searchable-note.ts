import { type NoteType, normalizeSearchText, type SearchableMediaFlags } from "@openstudy/domain";
import { stripHtmlToPlainText } from "./html-utils";
import {
  extractMediaAssetIdsFromImageOcclusion,
  extractMediaAssetIdsFromNote,
} from "./media-references";

const SOUND_OR_AUDIO_HTML_PATTERN = /\[sound:|<audio\b/i;
const IMAGE_HTML_PATTERN = /<img\b/i;

export function computeNoteMediaFlags(
  noteType: NoteType,
  fields: Readonly<Record<string, string>>,
  mimeTypeByAssetId: ReadonlyMap<string, string>,
): SearchableMediaFlags {
  let hasMedia = false;
  let hasAudio = false;
  let hasImage = false;

  const referencedIds = extractMediaAssetIdsFromNote(noteType, fields);
  if (referencedIds.length > 0) {
    hasMedia = true;
    for (const assetId of referencedIds) {
      const mime = mimeTypeByAssetId.get(assetId)?.toLowerCase() ?? "";
      if (mime.startsWith("audio/")) {
        hasAudio = true;
      } else if (mime.startsWith("image/")) {
        hasImage = true;
      }
    }
  }

  const kindByFieldName = new Map(noteType.fields.map((field) => [field.name, field.kind]));
  for (const [name, value] of Object.entries(fields)) {
    if (!value) {
      continue;
    }
    const kind = kindByFieldName.get(name);
    if (kind === "image_occlusion") {
      if (extractMediaAssetIdsFromImageOcclusion(value).length > 0) {
        hasImage = true;
        hasMedia = true;
      }
      continue;
    }
    if (SOUND_OR_AUDIO_HTML_PATTERN.test(value)) {
      hasAudio = true;
      hasMedia = true;
    }
    if (kind !== "plain_text" && IMAGE_HTML_PATTERN.test(value)) {
      hasImage = true;
      hasMedia = true;
    }
  }

  return { hasMedia, hasAudio, hasImage };
}

export function buildSearchableFieldMaps(
  noteType: NoteType,
  fields: Readonly<Record<string, string>>,
): {
  readonly plainFields: Record<string, string>;
  readonly normalizedFields: Record<string, string>;
  readonly sortFieldDisplay: string;
} {
  const kindByName = new Map(noteType.fields.map((f) => [f.name, f.kind]));
  const plainFields: Record<string, string> = {};
  const normalizedFields: Record<string, string> = {};

  for (const [name, rawValue] of Object.entries(fields)) {
    const kind = kindByName.get(name);
    if (kind === "image_occlusion") {
      // Do not pollute full-text search with raw JSON schema keys
      plainFields[name] = "";
      normalizedFields[name] = "";
      continue;
    }
    const plain = kind === "plain_text" ? rawValue : stripHtmlToPlainText(rawValue);
    plainFields[name] = plain;
    normalizedFields[name] = normalizeSearchText(rawValue);
  }

  const sortedFields = [...noteType.fields].sort((a, b) => a.ordinal - b.ordinal);
  const sortFieldDef =
    sortedFields.find((f) => f.isSortField) ??
    sortedFields.find((f) => f.kind !== "image_occlusion") ??
    sortedFields[0];

  let sortFieldDisplay = "";
  if (sortFieldDef) {
    const rawSort = fields[sortFieldDef.name] ?? "";
    if (sortFieldDef.kind === "image_occlusion") {
      const headerField = sortedFields.find((f) => f.kind !== "image_occlusion");
      const rawFallback = headerField ? (fields[headerField.name] ?? "") : "";
      sortFieldDisplay = stripHtmlToPlainText(rawFallback)
        .replace(/\[sound:[^\]]*\]/gi, "")
        .replace(/\s+/g, " ")
        .trim();
      if (!sortFieldDisplay) {
        sortFieldDisplay = "Image Occlusion";
      }
    } else {
      sortFieldDisplay = stripHtmlToPlainText(rawSort)
        .replace(/\[sound:[^\]]*\]/gi, "")
        .replace(/\{\{c\d+::([\s\S]*?)\}\}/gi, (_full, inner: string) => {
          const splitIdx = inner.indexOf("::");
          return splitIdx === -1 ? inner : inner.slice(0, splitIdx);
        })
        .replace(/\s+/g, " ")
        .trim();
    }
  }

  return {
    plainFields,
    normalizedFields,
    sortFieldDisplay: sortFieldDisplay || "(Empty)",
  };
}
