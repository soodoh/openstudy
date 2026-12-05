import type { NoteType } from "@openstudy/domain";
import { decodeHtmlEntities } from "./html-utils";
import type { AudioCue } from "./types";

export const OPENSTUDY_MEDIA_SCHEME = "openstudy-media://";

const MEDIA_ASSET_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MEDIA_URI_EXACT_PATTERN = /^openstudy-media:\/\/([A-Za-z0-9][A-Za-z0-9._-]{0,127})$/;
const MEDIA_URI_GLOBAL_PATTERN = /openstudy-media:\/\/([A-Za-z0-9][A-Za-z0-9._-]{0,127})/g;
const SOUND_TAG_PATTERN = /\[sound:([^\]]+)\]/gi;
const CSS_URL_PATTERN = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]+))\s*\)/gi;

const HTML_MEDIA_ATTR_NAMES = new Set(["src", "data", "poster"]);

export function isValidMediaAssetId(id: string): boolean {
  return MEDIA_ASSET_ID_PATTERN.test(id) && id !== "." && id !== ".." && !id.includes("..");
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

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function collectSoundTagMediaIds(
  text: string,
  collector: ReturnType<typeof createIdCollector>,
): void {
  if (!text?.toLowerCase().includes("[sound:")) {
    return;
  }
  const regex = new RegExp(SOUND_TAG_PATTERN.source, "gi");
  for (let match = regex.exec(text); match !== null; match = regex.exec(text)) {
    const inner = decodeHtmlEntities(match[1] ?? "").trim();
    collector.addFromUri(inner);
  }
}

function collectCssUrlMediaIds(css: string, collector: ReturnType<typeof createIdCollector>): void {
  if (!css?.includes(OPENSTUDY_MEDIA_SCHEME)) {
    return;
  }
  const cleaned = stripCssComments(css);
  const regex = new RegExp(CSS_URL_PATTERN.source, "gi");
  for (let match = regex.exec(cleaned); match !== null; match = regex.exec(cleaned)) {
    const rawUrl = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    collector.addFromUri(rawUrl);
  }
}

export function extractMediaAssetIdsFromCss(css: string): string[] {
  const collector = createIdCollector();
  collectCssUrlMediaIds(css, collector);
  return collector.values();
}

function findTagEnd(html: string, startIndex: number): number {
  let quote: string | null = null;
  for (let i = startIndex; i < html.length; i += 1) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return -1;
}

function parseAttributesForMedia(
  rawAttrs: string,
  collector: ReturnType<typeof createIdCollector>,
): void {
  let i = 0;
  const len = rawAttrs.length;

  while (i < len) {
    while (i < len && /\s/.test(rawAttrs[i] ?? "")) {
      i += 1;
    }
    if (i >= len || rawAttrs[i] === "/") {
      break;
    }

    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(rawAttrs[i] ?? "")) {
      i += 1;
    }
    const name = rawAttrs.slice(nameStart, i).toLowerCase();
    if (!name) {
      i += 1;
      continue;
    }

    while (i < len && /\s/.test(rawAttrs[i] ?? "")) {
      i += 1;
    }

    let value = "";
    let hasValue = false;
    if (i < len && rawAttrs[i] === "=") {
      hasValue = true;
      i += 1;
      while (i < len && /\s/.test(rawAttrs[i] ?? "")) {
        i += 1;
      }
      if (i < len && (rawAttrs[i] === '"' || rawAttrs[i] === "'")) {
        const quote = rawAttrs[i];
        i += 1;
        const valStart = i;
        while (i < len && rawAttrs[i] !== quote) {
          i += 1;
        }
        value = rawAttrs.slice(valStart, i);
        if (i < len && rawAttrs[i] === quote) {
          i += 1;
        }
      } else {
        const valStart = i;
        while (i < len && !/[\s>]/.test(rawAttrs[i] ?? "")) {
          i += 1;
        }
        value = rawAttrs.slice(valStart, i);
      }
    }

    if (!hasValue || !value) {
      continue;
    }

    const decoded = decodeHtmlEntities(value).trim();
    if (HTML_MEDIA_ATTR_NAMES.has(name)) {
      collector.addFromUri(decoded);
    } else if (name === "style") {
      collectCssUrlMediaIds(decoded, collector);
    }
  }
}

/**
 * Extracts `openstudy-media://<mediaAssetId>` references from HTML (`src`, `data`, `poster`
 * attributes, inline `style` / `<style>` CSS `url(...)`, and `[sound:openstudy-media://...]`),
 * ignoring HTML comments and plain body text mentions (ADR-0011).
 */
export function extractMediaAssetIdsFromHtml(html: string): string[] {
  if (!html) {
    return [];
  }

  const collector = createIdCollector();
  let i = 0;
  const len = html.length;

  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      collectSoundTagMediaIds(html.slice(i), collector);
      break;
    }

    if (lt > i) {
      collectSoundTagMediaIds(html.slice(i, lt), collector);
    }

    // Skip HTML comments
    if (html.startsWith("<!--", lt)) {
      const endComment = html.indexOf("-->", lt + 4);
      i = endComment === -1 ? len : endComment + 3;
      continue;
    }

    // Skip declarations / processing instructions
    if (html[lt + 1] === "!" || html[lt + 1] === "?") {
      const gt = html.indexOf(">", lt + 2);
      i = gt === -1 ? len : gt + 1;
      continue;
    }

    const gt = findTagEnd(html, lt + 1);
    if (gt === -1) {
      collectSoundTagMediaIds(html.slice(lt), collector);
      break;
    }

    const inside = html.slice(lt + 1, gt).trim();
    i = gt + 1;

    if (!inside || inside.startsWith("/")) {
      continue;
    }

    const openMatch = /^([a-zA-Z][a-zA-Z0-9-]*)([\s\S]*)$/.exec(inside);
    if (!openMatch) {
      continue;
    }

    const tagName = (openMatch[1] ?? "").toLowerCase();
    const rawRest = openMatch[2] ?? "";
    const selfClosing = rawRest.trimEnd().endsWith("/");
    const attrSource = selfClosing ? rawRest.trimEnd().slice(0, -1) : rawRest;

    if (attrSource) {
      parseAttributesForMedia(attrSource, collector);
    }

    if (tagName === "style" && !selfClosing) {
      const closePattern = /<\/\s*style\b[^>]*>/i;
      const remaining = html.slice(i);
      const closeMatch = closePattern.exec(remaining);
      const cssBody = closeMatch ? remaining.slice(0, closeMatch.index) : remaining;
      collectCssUrlMediaIds(cssBody, collector);
      i = closeMatch ? i + closeMatch.index + closeMatch[0].length : len;
    }
  }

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
      collectSoundTagMediaIds(value, collector);
    } else {
      for (const id of extractMediaAssetIdsFromHtml(value)) {
        collector.add(id);
      }
    }
  }

  return collector.values();
}

export function extractMediaAssetIdsFromNoteType(
  noteType: Pick<NoteType, "css" | "cardTemplates">,
): string[] {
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
  readonly noteType?: Pick<NoteType, "css" | "cardTemplates">;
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
    if (!cue.mediaAssetId) {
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
