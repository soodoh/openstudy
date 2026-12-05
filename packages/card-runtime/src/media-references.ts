import { type CardTemplate, isValidMediaAssetIdentifier, type NoteType } from "@openstudy/domain";
import {
  decodeHtmlEntities,
  escapeHtmlAttribute,
  findHtmlTagEnd,
  parseHtmlTagAttributes,
} from "./html-utils";
import type { AudioCue } from "./types";

export const OPENSTUDY_MEDIA_SCHEME = "openstudy-media://";

const MEDIA_URI_EXACT_PATTERN = /^openstudy-media:\/\/([A-Za-z0-9][A-Za-z0-9._-]{0,127})$/;
const MEDIA_URI_GLOBAL_PATTERN = /openstudy-media:\/\/([A-Za-z0-9][A-Za-z0-9._-]{0,127})/g;
const SOUND_TAG_PATTERN = /\[sound:([^\]]+)\]/gi;
const CSS_REFERENCE_PATTERN =
  /\/\*[\s\S]*?(?:\*\/|$)|(?<![\w-])url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]+))\s*\)|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/gi;

const HTML_MEDIA_ATTR_NAMES = new Set(["src", "data", "poster"]);

export function isValidMediaAssetId(id: string): boolean {
  return isValidMediaAssetIdentifier(id);
}

export function formatMediaAssetUri(mediaAssetId: string): string {
  const trimmed = mediaAssetId.trim();
  if (!isValidMediaAssetId(trimmed)) {
    throw new Error(`Invalid Media Asset ID "${mediaAssetId}".`);
  }
  return `${OPENSTUDY_MEDIA_SCHEME}${trimmed}`;
}

export function parseMediaAssetUri(rawUri: string): string | null {
  const trimmed = rawUri.trim();
  const match = MEDIA_URI_EXACT_PATTERN.exec(trimmed);
  const id = match?.[1];
  if (!id || !isValidMediaAssetId(id)) {
    return null;
  }
  return id;
}

function createIdCollector(): {
  add(rawId: string | null | undefined): void;
  addFromUri(rawUri: string | null | undefined): void;
  values(): string[];
} {
  const seen = new Set<string>();
  const ids: string[] = [];

  const add = (rawId: string | null | undefined) => {
    if (!rawId) {
      return;
    }
    const trimmed = rawId.trim();
    if (!isValidMediaAssetId(trimmed) || seen.has(trimmed)) {
      return;
    }
    seen.add(trimmed);
    ids.push(trimmed);
  };

  return {
    add,
    addFromUri(rawUri: string | null | undefined) {
      if (!rawUri) {
        return;
      }
      add(parseMediaAssetUri(rawUri));
    },
    values: () => ids,
  };
}

type MediaReferenceResolver = (reference: string) => string | null | undefined;

function rewriteSoundReferences(text: string, resolve: MediaReferenceResolver): string {
  return text.replace(SOUND_TAG_PATTERN, (full, raw: string) => {
    const resolved = resolve(decodeHtmlEntities(raw).trim());
    return resolved == null ? full : `[sound:${resolved}]`;
  });
}

/** Visits CSS url(...) references, but not comments or CSS string literals. */
export function rewriteMediaReferencesInCss(css: string, resolve: MediaReferenceResolver): string {
  return css.replace(CSS_REFERENCE_PATTERN, (full, double, single, bare) => {
    const raw: string | undefined = double ?? single ?? bare;
    if (raw === undefined) return full;
    const resolved = resolve(raw.trim());
    if (resolved == null) return full;
    return `url("${resolved.replace(/["\\\n\r\f]/g, (char) => `\\${char.charCodeAt(0).toString(16)} `)}")`;
  });
}

export function isSafeInlineMediaStyleValue(value: string): boolean {
  const otherTokens = value.replace(CSS_REFERENCE_PATTERN, (full, double, single, bare) => {
    const raw: string | undefined = double ?? single ?? bare;
    return raw !== undefined && parseMediaAssetUri(raw) ? " " : full;
  });
  // Allow positions, sizes and other shorthand tokens, but no additional CSS functions.
  return otherTokens !== value && /^[a-z\d\s.,#%/+-]*$/i.test(otherTokens);
}

export function extractMediaAssetIdsFromCss(css: string): string[] {
  if (!css?.includes(OPENSTUDY_MEDIA_SCHEME)) return [];
  const collector = createIdCollector();
  rewriteMediaReferencesInCss(css, (uri) => {
    collector.addFromUri(uri);
    return undefined;
  });
  return collector.values();
}

function rewriteAttributeReferences(
  rawAttrs: string,
  resolve: MediaReferenceResolver,
  inspectScript?: (script: string) => void,
): string {
  let result = "";
  let cursor = 0;
  for (const attr of parseHtmlTagAttributes(rawAttrs)) {
    if (!attr.hasValue || !attr.value) continue;
    const decoded = decodeHtmlEntities(attr.value);
    if (attr.name.startsWith("on")) inspectScript?.(decoded);
    const resolved = HTML_MEDIA_ATTR_NAMES.has(attr.name)
      ? resolve(decoded.trim())
      : attr.name === "style"
        ? rewriteMediaReferencesInCss(decoded, resolve)
        : null;
    if (resolved == null || resolved === decoded) continue;
    result += `${rawAttrs.slice(cursor, attr.valueStart)}"${escapeHtmlAttribute(resolved)}"`;
    cursor = attr.valueEnd;
  }
  return result + rawAttrs.slice(cursor);
}

/** Visits HTML media attributes, CSS URLs and audio cues, preserving comments and script bodies. */
export function rewriteMediaReferencesInHtml(
  html: string,
  resolve: MediaReferenceResolver,
  inspectScript?: (script: string) => void,
): string {
  const parts: string[] = [];
  const tagStart = /<(?=[!?]|\/?[a-z])/gi;
  let i = 0;
  while (i < html.length) {
    tagStart.lastIndex = i;
    const lt = tagStart.exec(html)?.index;
    if (lt === undefined) {
      parts.push(rewriteSoundReferences(html.slice(i), resolve));
      break;
    }
    parts.push(rewriteSoundReferences(html.slice(i, lt), resolve));
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      i = end === -1 ? html.length : end + 3;
      parts.push(html.slice(lt, i));
      continue;
    }
    const gt = findHtmlTagEnd(html, lt + 1);
    if (gt === -1) {
      parts.push(rewriteSoundReferences(html.slice(lt), resolve));
      break;
    }

    i = gt + 1;
    const openMatch = /^([a-zA-Z][a-zA-Z0-9-]*)([\s\S]*)$/.exec(html.slice(lt + 1, gt));
    const name = openMatch?.[1];
    if (!name) {
      parts.push(html.slice(lt, i));
      continue;
    }
    const tagName = name.toLowerCase();
    const rest = openMatch[2] ?? "";
    const selfClosing = rest.trimEnd().endsWith("/");
    const attrEnd = selfClosing ? rest.trimEnd().length - 1 : rest.length;
    parts.push(
      `<${name}${rewriteAttributeReferences(rest.slice(0, attrEnd), resolve, inspectScript)}${rest.slice(attrEnd)}>`,
    );

    if (tagName === "style" || tagName === "script") {
      // In HTML, even a slash on an opening raw-text tag does not close it.
      const close =
        tagName === "style"
          ? /<\/style(?:\s[^>]*|\/[^>]*)?>/gi
          : /<\/script(?:\s[^>]*|\/[^>]*)?>/gi;
      close.lastIndex = i;
      const match = close.exec(html);
      const body = html.slice(i, match?.index ?? html.length);
      if (tagName === "style") {
        parts.push(rewriteMediaReferencesInCss(body, resolve));
      } else {
        inspectScript?.(body);
        parts.push(body);
      }
      if (match) parts.push(match[0]);
      i = match ? close.lastIndex : html.length;
    }
  }
  return parts.join("");
}

/** Extracts canonical references from HTML media attributes, CSS URLs and audio cues (ADR-0011). */
export function extractMediaAssetIdsFromHtml(html: string): string[] {
  if (!html?.includes(OPENSTUDY_MEDIA_SCHEME) && !html?.includes("&#")) return [];
  const collector = createIdCollector();
  rewriteMediaReferencesInHtml(html, (uri) => {
    collector.addFromUri(uri);
    return undefined;
  });
  return collector.values();
}

export type ImageOcclusionMediaPayload =
  | string
  | { readonly imageAssetId?: unknown }
  | null
  | undefined;

/**
 * Extracts the structured `imageAssetId` reference from an Image Occlusion field payload
 * (JSON string or parsed object).
 */
export function extractMediaAssetIdsFromImageOcclusion(
  payload: ImageOcclusionMediaPayload,
): string[] {
  if (!payload) {
    return [];
  }

  let parsed: unknown = payload;
  if (typeof payload === "string") {
    const trimmed = payload.trim();
    if (!trimmed) {
      return [];
    }
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }

  if (!parsed || typeof parsed !== "object") {
    return [];
  }

  const rawAssetId = (parsed as { readonly imageAssetId?: unknown }).imageAssetId;
  if (typeof rawAssetId !== "string") {
    return [];
  }

  const trimmed = rawAssetId.trim();
  const collector = createIdCollector();
  if (trimmed.startsWith(OPENSTUDY_MEDIA_SCHEME)) {
    collector.addFromUri(trimmed);
  } else {
    collector.add(trimmed);
  }
  return collector.values();
}

export function extractMediaAssetIdsFromText(text: string): string[] {
  if (!text?.includes(OPENSTUDY_MEDIA_SCHEME)) {
    return [];
  }
  const collector = createIdCollector();
  const regex = new RegExp(MEDIA_URI_GLOBAL_PATTERN.source, "g");
  for (let match = regex.exec(text); match !== null; match = regex.exec(text)) {
    collector.add(match[1]);
  }
  return collector.values();
}

export function extractMediaAssetIdsFromNote(
  noteType: Pick<NoteType, "fields">,
  fields: Readonly<Record<string, string>>,
): string[] {
  const kindByName = new Map(noteType.fields.map((field) => [field.name, field.kind]));
  const collector = createIdCollector();

  for (const [name, value] of Object.entries(fields)) {
    if (!value) {
      continue;
    }
    const kind = kindByName.get(name);
    if (kind === "image_occlusion") {
      for (const id of extractMediaAssetIdsFromImageOcclusion(value)) {
        collector.add(id);
      }
    } else if (kind === "plain_text") {
      rewriteSoundReferences(value, (uri) => {
        collector.addFromUri(uri);
        return undefined;
      });
    } else {
      for (const id of extractMediaAssetIdsFromHtml(value)) {
        collector.add(id);
      }
    }
  }

  return collector.values();
}

interface NoteTypeMedia {
  readonly css: string;
  readonly cardTemplates: readonly Pick<CardTemplate, "frontTemplate" | "backTemplate">[];
}

export function extractMediaAssetIdsFromNoteType(noteType: NoteTypeMedia): string[] {
  const collector = createIdCollector();

  for (const id of extractMediaAssetIdsFromCss(noteType.css)) {
    collector.add(id);
  }

  for (const template of noteType.cardTemplates) {
    for (const id of extractMediaAssetIdsFromHtml(template.frontTemplate)) {
      collector.add(id);
    }
    for (const id of extractMediaAssetIdsFromHtml(template.backTemplate)) {
      collector.add(id);
    }
  }

  return collector.values();
}

export interface ExtractMediaAssetIdsInput {
  readonly htmlSnippets?: readonly string[];
  readonly cssSnippets?: readonly string[];
  readonly imageOcclusionPayloads?: readonly ImageOcclusionMediaPayload[];
  readonly noteType?: NoteTypeMedia;
  readonly note?: {
    readonly noteType: Pick<NoteType, "fields">;
    readonly fields: Readonly<Record<string, string>>;
  };
  readonly extraAssetIds?: readonly string[];
}

/**
 * Single canonical deduplicated extractor for `openstudy-media://<mediaAssetId>` references
 * across Rich Text / Cloze Text HTML (`src`, `data`, `poster`), `[sound:openstudy-media://...]`,
 * Note Type CSS `url(...)`, Card Template HTML, and structured Image Occlusion `imageAssetId` fields
 * (ADR-0011).
 */
export function extractMediaAssetIds(input: ExtractMediaAssetIdsInput): string[] {
  const collector = createIdCollector();

  if (input.noteType) {
    for (const id of extractMediaAssetIdsFromNoteType(input.noteType)) {
      collector.add(id);
    }
  }

  if (input.note) {
    for (const id of extractMediaAssetIdsFromNote(input.note.noteType, input.note.fields)) {
      collector.add(id);
    }
  }

  for (const snippet of input.htmlSnippets ?? []) {
    for (const id of extractMediaAssetIdsFromHtml(snippet)) {
      collector.add(id);
    }
  }

  for (const snippet of input.cssSnippets ?? []) {
    for (const id of extractMediaAssetIdsFromCss(snippet)) {
      collector.add(id);
    }
  }

  for (const payload of input.imageOcclusionPayloads ?? []) {
    for (const id of extractMediaAssetIdsFromImageOcclusion(payload)) {
      collector.add(id);
    }
  }

  for (const id of input.extraAssetIds ?? []) {
    if (id.startsWith(OPENSTUDY_MEDIA_SCHEME)) {
      collector.addFromUri(id);
    } else {
      collector.add(id);
    }
  }

  return collector.values();
}

/**
 * Rewrites `openstudy-media://<mediaAssetId>` URIs in rendered HTML or CSS using a host URL resolver.
 * Any ID for which `resolveUrl` returns `null` or `undefined` is left untouched.
 */
export function rewriteMediaAssetUris(
  content: string,
  resolveUrl: (mediaAssetId: string) => string | null | undefined,
): string {
  if (!content?.includes(OPENSTUDY_MEDIA_SCHEME)) {
    return content;
  }
  const regex = new RegExp(MEDIA_URI_GLOBAL_PATTERN.source, "g");
  return content.replace(regex, (fullMatch, id: string) => {
    if (!isValidMediaAssetId(id)) {
      return fullMatch;
    }
    const resolved = resolveUrl(id);
    return typeof resolved === "string" && resolved.length > 0 ? resolved : fullMatch;
  });
}

/**
 * Rewrites `AudioCue` entries referencing `openstudy-media://<mediaAssetId>` into resolved URLs.
 */
export function rewriteAudioCues(
  audio: readonly AudioCue[],
  resolveUrl: (mediaAssetId: string) => string | null | undefined,
): AudioCue[] {
  return audio.map((cue) => {
    if (cue.kind !== "sound" || !cue.mediaAssetId) {
      return cue;
    }
    const resolved = resolveUrl(cue.mediaAssetId);
    if (!resolved) {
      return cue;
    }
    return {
      ...cue,
      src: resolved,
    };
  });
}
