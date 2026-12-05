import {
  decodeHtmlEntities,
  formatClozeGenerationKey,
  listCardsSync,
  parseMediaAssetUri,
  parseTemplate,
  sanitizeNoteFields,
} from "@openstudy/card-runtime";
import {
  IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE,
  type NoteType,
  normalizeTagList,
  serializeImageOcclusionPayload,
  validateNoteTypeInput,
} from "@openstudy/domain";
import {
  hasVerifiedIoEnhancedPresentation,
  IO_ENHANCED_MASK_CSS,
  isIoEnhanced,
  labelLegacyIoEnhanced,
  legacyEnhancedFieldRole,
  nativeEnhancedFieldName,
  prepareIoEnhancedNote,
} from "./io-enhanced-import";
import type { createAnkiMediaMapper } from "./media-import";
import {
  decodeNativeAnkiImageOcclusion,
  hasStockNativeOcclusionPresentation,
  NATIVE_ANKI_MASK_CSS,
  nativeAnkiOcclusionGenerationKey,
  nativeImageOcclusionSchema,
} from "./native-image-occlusion";
import type { AnkiCard, AnkiNote, AnkiNotetype, AnkiNotetypeKind } from "./types";

const NOTE_TYPE_KINDS = { normal: "standard", cloze: "cloze" } as const satisfies Record<
  AnkiNotetypeKind,
  NoteType["kind"]
>;
const UNVERIFIED_ENHANCED = {
  ok: false,
  reason: "IO Enhanced templates or styles are not verified playable in the sandbox",
} as const;

interface SourceMember {
  readonly id: bigint | null;
  readonly name: string;
  readonly ordinal: number;
}

interface BoundMember {
  readonly sourceId: string | null;
  readonly name: string;
  readonly ordinal: number;
  readonly nativeId: string;
}

export interface AnkiNoteTypeBinding {
  readonly fields: readonly BoundMember[];
  readonly templates: readonly BoundMember[];
}

export interface AnkiNoteTypeMapping {
  readonly fieldNamesByOrdinal: ReadonlyMap<number, string>;
  readonly templateKeysByOrdinal: ReadonlyMap<number, string>;
  readonly sourceFieldCount: number;
}

const FILTERS = new Set(["text", "furigana", "kanji", "kana", "hint", "type"]);
const LATEX = /\[(?:latex|\$\$?)\]/i;
const ADD_ON_HOOK =
  /\b(?:pycmd\s*\(|bridgeCommand\s*\(|anki(?:\s*\.\s*[\w$]+)+\s*\(|AnkiDroidJS\b)/i;
const MAX_TEMPLATE_LENGTH = 256 * 1024;
const MAX_TEMPLATE_TAGS = 1024;
const SOUND_REFERENCE = /\[sound:([^\]]+)\]/gi;

function hasUnresolvedSound(text: string): boolean {
  for (const match of text.matchAll(SOUND_REFERENCE)) {
    if (!parseMediaAssetUri(decodeHtmlEntities(match[1] ?? ""))) return true;
  }
  return false;
}

function boundedTemplate(source: string): boolean {
  if (source.length > MAX_TEMPLATE_LENGTH) return false;
  let open = source.indexOf("{{");
  for (let count = 0; open !== -1; count += 1) {
    if (count === MAX_TEMPLATE_TAGS) return false;
    open = source.indexOf("{{", open + 2);
  }
  return true;
}

function isClozeFilter(filter: string): boolean {
  return filter === "cloze" || filter === "cloze-only";
}

function inspectTemplate(
  template: string,
  kind: NoteType["kind"],
  issues: Set<string>,
  clozeFieldNames: Set<string>,
): void {
  const nodes = [...parseTemplate(template)];
  for (let node = nodes.pop(); node; node = nodes.pop()) {
    if (node.type === "section") {
      for (const child of node.children) nodes.push(child);
    } else if (node.type === "field") {
      const filters = node.filters.map((filter) => filter.toLowerCase());
      const typeIn = filters.includes("type");
      if (kind === "cloze" && filters.some(isClozeFilter)) {
        clozeFieldNames.add(node.fieldName.toLowerCase());
      }
      if (
        filters.some(
          (filter) =>
            !(
              FILTERS.has(filter) ||
              (kind === "cloze" && isClozeFilter(filter)) ||
              (typeIn ? filter === "ci" || filter === "nc" : /^tts(?:\s|$)/.test(filter))
            ),
        )
      )
        issues.add("Unsupported template filters");
    }
  }
  if (ADD_ON_HOOK.test(template)) issues.add("Anki add-on hooks are unavailable");
  if (LATEX.test(template)) issues.add("Compiled-on-demand LaTeX is unavailable");
  if (hasUnresolvedSound(template)) issues.add("Unresolved audio cues will not play");
}

function orderedMembers<T extends SourceMember>(members: readonly T[]): T[] | null {
  const ordered = members.toSorted((a, b) => a.ordinal - b.ordinal);
  const ids = new Set<string>();
  for (const [index, member] of ordered.entries()) {
    if (
      member.ordinal !== index ||
      !member.name ||
      member.name.trim() !== member.name ||
      member.name === "__proto__"
    )
      return null;
    if (member.id !== null) {
      const id = String(member.id);
      if (ids.has(id)) return null;
      ids.add(id);
    }
  }
  return ordered;
}

export function mapAnkiNoteType(
  source: AnkiNotetype,
  context: {
    collectionId: string;
    now: number;
    newId: () => string;
    deckIds: ReadonlyMap<number, string>;
  },
  nativeEnhanced = false,
):
  | { ok: false; reason: string }
  | { ok: true; noteType: NoteType; schema: AnkiNoteTypeBinding; issues: readonly string[] } {
  const native = nativeImageOcclusionSchema(source);
  if (
    source.originalStockKind === "image_occlusion" &&
    (!native || !hasStockNativeOcclusionPresentation(source))
  )
    return {
      ok: false,
      reason: "Unsupported native Anki Image Occlusion fields, templates, or mask styles",
    };
  const enhanced = isIoEnhanced(source);
  if ((enhanced || nativeEnhanced) && !hasVerifiedIoEnhancedPresentation(source))
    return UNVERIFIED_ENHANCED;
  const isImageOcclusion = native !== null || nativeEnhanced;
  const kind = isImageOcclusion ? "image_occlusion" : NOTE_TYPE_KINDS[source.kind];
  const fields = orderedMembers(source.fields);
  const templates = orderedMembers(source.templates);
  if (
    !fields?.length ||
    !templates?.length ||
    !fields[source.sortFieldIndex] ||
    (kind === "cloze" && templates.length !== 1)
  ) {
    return { ok: false, reason: "Invalid source Note Type schema" };
  }
  if (
    templates.some(
      (template) =>
        !boundedTemplate(template.questionFormat) || !boundedTemplate(template.answerFormat),
    )
  ) {
    return { ok: false, reason: "Card Template exceeds import complexity limits" };
  }
  const id = context.newId();
  const issues = new Set<string>();
  const clozeFieldNames = new Set<string>();
  if (!isImageOcclusion)
    for (const template of templates) {
      inspectTemplate(template.questionFormat, kind, issues, clozeFieldNames);
      inspectTemplate(template.answerFormat, kind, issues, clozeFieldNames);
    }
  const importedFields = fields.filter(({ ordinal }) =>
    nativeEnhanced
      ? nativeEnhancedFieldName(ordinal) !== undefined
      : ordinal !== native?.image.ordinal,
  );
  const nativeBlueprint = IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE;
  const nativeTemplate = nativeBlueprint.cardTemplates[0];
  const noteType: NoteType = {
    id,
    collectionId: context.collectionId,
    name:
      enhanced && !nativeEnhanced ? labelLegacyIoEnhanced(source.name.trim()) : source.name.trim(),
    kind,
    builtInKind: null,
    css: isImageOcclusion
      ? `${nativeBlueprint.css}\n${nativeEnhanced ? IO_ENHANCED_MASK_CSS : NATIVE_ANKI_MASK_CSS}`
      : source.css,
    createdAt: context.now,
    updatedAt: context.now,
    fields: importedFields.map((field, index) => ({
      id: context.newId(),
      name:
        (nativeEnhanced ? nativeEnhancedFieldName(field.ordinal) : native?.fieldName(field.tag)) ??
        field.name,
      ordinal: index,
      kind:
        field.ordinal === (nativeEnhanced ? 3 : native?.occlusion.ordinal)
          ? "image_occlusion"
          : clozeFieldNames.has(field.name.toLowerCase())
            ? "cloze_text"
            : "rich_text",
      sticky: field.sticky,
      rtl: field.rtl,
      isSortField:
        (nativeEnhanced ? 1 : (native?.header.ordinal ?? source.sortFieldIndex)) === field.ordinal,
    })),
    cardTemplates: templates.map((template) => {
      const deckOverrideId =
        template.targetDeckId === null
          ? null
          : (context.deckIds.get(template.targetDeckId) ?? null);
      if (template.targetDeckId !== null && deckOverrideId === null)
        issues.add("Card Template Home Deck override could not be mapped");
      return {
        id: context.newId(),
        noteTypeId: id,
        name: template.name,
        ordinal: template.ordinal,
        frontTemplate:
          nativeTemplate && isImageOcclusion
            ? nativeTemplate.frontTemplate
            : template.questionFormat,
        backTemplate:
          nativeTemplate && isImageOcclusion ? nativeTemplate.backTemplate : template.answerFormat,
        deckOverrideId,
      };
    }),
  };
  if (!validateNoteTypeInput(noteType).ok)
    return { ok: false, reason: "Invalid source Note Type schema" };
  return {
    ok: true,
    noteType,
    schema: {
      fields: importedFields.map((field, index) =>
        bindMember(field, noteType.fields[index]?.id ?? ""),
      ),
      templates: templates.map((template, index) =>
        bindMember(template, noteType.cardTemplates[index]?.id ?? ""),
      ),
    },
    issues: [...issues],
  };
}

function bindMember(member: SourceMember, nativeId: string): BoundMember {
  return {
    sourceId: member.id?.toString() ?? null,
    name: member.name,
    ordinal: member.ordinal,
    nativeId,
  };
}

function matchMembers<T extends { id: string; name: string }>(
  source: readonly SourceMember[],
  binding: readonly BoundMember[],
  native: readonly T[],
): Map<number, T> | null {
  if (source.length !== binding.length) return null;
  const byOrdinal = new Map(binding.map((member) => [member.ordinal, member]));
  const nativeById = new Map(native.map((member) => [member.id, member]));
  const boundBySourceId = new Map(
    binding.filter((member) => member.sourceId !== null).map((member) => [member.sourceId, member]),
  );
  const result = new Map<number, T>();
  const matched = new Set<string>();
  for (const member of source) {
    const ordinal = byOrdinal.get(member.ordinal);
    const byIdentity = member.id === null ? undefined : boundBySourceId.get(String(member.id));
    const candidate =
      byIdentity ??
      (ordinal && (member.id === null || ordinal.sourceId === null) && ordinal.name === member.name
        ? ordinal
        : undefined);
    const target = candidate && nativeById.get(candidate.nativeId);
    if (!target || matched.has(target.id)) return null;
    matched.add(target.id);
    result.set(member.ordinal, target);
  }
  return result;
}

export function matchAnkiNoteTypeSchema(
  source: AnkiNotetype,
  schema: AnkiNoteTypeBinding,
  target: NoteType,
  nativeEnhanced = false,
): AnkiNoteTypeMapping | null {
  const native = nativeImageOcclusionSchema(source);
  const kind = native || nativeEnhanced ? "image_occlusion" : NOTE_TYPE_KINDS[source.kind];
  if (target.kind !== kind) return null;
  const sourceFields = orderedMembers(source.fields);
  const sourceTemplates = orderedMembers(source.templates);
  if (!sourceFields || !sourceTemplates) return null;
  const importedFields = sourceFields.filter(({ ordinal }) =>
    nativeEnhanced
      ? nativeEnhancedFieldName(ordinal) !== undefined
      : ordinal !== native?.image.ordinal,
  );
  let fields = matchMembers(importedFields, schema.fields, target.fields);
  if (!fields && native && hasStockNativeOcclusionPresentation(source)) {
    // Converted IO Enhanced bindings can predate member IDs. On native V3 export
    // their ordinals change, but the verified native tags still identify the same roles.
    const legacyRoles = new Map(
      schema.fields.map((member) => [legacyEnhancedFieldRole(member.ordinal, member.name), member]),
    );
    if (schema.fields.length === 3 && legacyRoles.size === 3 && !legacyRoles.has(undefined)) {
      const binding = importedFields.flatMap(({ id, tag, name, ordinal }) => {
        const member = legacyRoles.get(native.fieldName(tag));
        return member && (id === null || member.sourceId === null || member.sourceId === String(id))
          ? [{ ...member, name, ordinal }]
          : [];
      });
      if (binding.length === schema.fields.length)
        fields = matchMembers(importedFields, binding, target.fields);
    }
  }
  const templates = matchMembers(sourceTemplates, schema.templates, target.cardTemplates);
  const occlusionOrdinal = nativeEnhanced ? 3 : native?.occlusion.ordinal;
  if (
    !fields ||
    !templates ||
    (occlusionOrdinal !== undefined && fields.get(occlusionOrdinal)?.kind !== "image_occlusion")
  )
    return null;
  return {
    sourceFieldCount: sourceFields.length,
    fieldNamesByOrdinal: new Map([...fields].map(([ordinal, field]) => [ordinal, field.name])),
    templateKeysByOrdinal: new Map(
      [...templates].map(([ordinal, template]) => [ordinal, template.id]),
    ),
  };
}

export function mapAnkiNoteFields(note: AnkiNote, noteType: NoteType, schema: AnkiNoteTypeMapping) {
  if (note.fields.length !== schema.sourceFieldCount) return null;
  const fields = Object.fromEntries(
    [...schema.fieldNamesByOrdinal].map(([ordinal, name]) => [name, note.fields[ordinal] ?? ""]),
  );
  const sanitized = sanitizeNoteFields(noteType, fields);
  const issues: string[] = [];
  if (note.fields.some((field) => LATEX.test(field)))
    issues.push("Compiled-on-demand LaTeX is unavailable");
  if (note.fields.some(hasUnresolvedSound)) issues.push("Unresolved audio cues will not play");
  if (Object.keys(fields).some((name) => sanitized[name] !== fields[name]))
    issues.push("Note fields were sanitized");
  return {
    fields: sanitized,
    tags: normalizeTagList(note.tags.filter((tag) => tag.toLowerCase() !== "marked")),
    issues,
  };
}

export function prepareAnkiImportNote(
  note: AnkiNote,
  source: AnkiNotetype,
  media: Pick<
    ReturnType<typeof createAnkiMediaMapper>,
    "inspectImage" | "inspectIoEnhancedMask" | "rewriteIoEnhancedMask" | "rewriteNoteField"
  >,
  allowNativeEnhanced = true,
):
  | { ok: true; note: AnkiNote; nativeEnhanced?: true; issues: string[] }
  | { ok: false; reason: string } {
  if (isIoEnhanced(source)) {
    if (!hasVerifiedIoEnhancedPresentation(source)) return UNVERIFIED_ENHANCED;
    return prepareIoEnhancedNote(note, media, allowNativeEnhanced);
  }
  const native = nativeImageOcclusionSchema(source);
  if (!native)
    return {
      ok: true,
      note: { ...note, fields: note.fields.map(media.rewriteNoteField) },
      issues: [],
    };
  const image = media.inspectImage(note.fields[native.image.ordinal] ?? "");
  if (!image)
    return { ok: false, reason: "Missing or unsupported native Anki Image Occlusion base image" };
  const decoded = decodeNativeAnkiImageOcclusion(
    note.fields[native.occlusion.ordinal] ?? "",
    image,
  );
  if (!decoded.ok) return decoded;
  return {
    ok: true,
    note: {
      ...note,
      fields: note.fields.map((field, ordinal) =>
        ordinal === native.occlusion.ordinal
          ? serializeImageOcclusionPayload(decoded.payload)
          : ordinal === native.image.ordinal
            ? ""
            : media.rewriteNoteField(field),
      ),
    },
    issues: [
      "Native Anki Image Occlusion mask appearance can differ after rendering and quantization",
    ],
  };
}

function ankiGenerationKey(kind: NoteType["kind"], ordinal: number, schema: AnkiNoteTypeMapping) {
  switch (kind) {
    case "standard":
      return schema.templateKeysByOrdinal.get(ordinal);
    case "cloze":
      return formatClozeGenerationKey(ordinal + 1);
    case "image_occlusion":
      return nativeAnkiOcclusionGenerationKey(ordinal);
    case "programmable":
      return undefined;
    default: {
      const exhaustive: never = kind;
      throw new Error(`Unhandled Note Type kind: ${String(exhaustive)}`);
    }
  }
}

/** Ordinals are read only inside the validated source Note Type and matched Note. */
export function matchAnkiCardGenerations(
  noteType: NoteType,
  fields: Readonly<Record<string, string>>,
  schema: AnkiNoteTypeMapping,
  sourceCards: readonly AnkiCard[],
): ReadonlyMap<string, AnkiCard> {
  const expectedKeys = new Set(
    listCardsSync(noteType, { fields }).map((spec) => spec.generationKey),
  );
  const pairs = new Map<string, AnkiCard>();
  const ambiguous = new Set<string>();
  for (const card of sourceCards) {
    const key = ankiGenerationKey(noteType.kind, card.ordinal, schema);
    if (!key || !expectedKeys.has(key) || ambiguous.has(key)) continue;
    if (pairs.has(key)) {
      pairs.delete(key);
      ambiguous.add(key);
    } else {
      pairs.set(key, card);
    }
  }
  return pairs;
}
