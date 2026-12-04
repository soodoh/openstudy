import type { NoteType } from "@openstudy/domain";
import { decodeHtmlEntities, escapeHtmlAttribute, escapeHtmlText } from "./html-utils";

export const OPENSTUDY_MEDIA_SCHEME = "openstudy-media://";

const ALLOWED_TAGS = new Set([
  // Formatting & text
  "p",
  "br",
  "div",
  "span",
  "b",
  "strong",
  "i",
  "em",
  "u",
  "s",
  "del",
  "ins",
  "mark",
  "small",
  "code",
  "pre",
  "blockquote",
  "hr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "abbr",
  "cite",
  "kbd",
  "q",
  "samp",
  "var",
  "wbr",
  // Lists
  "ul",
  "ol",
  "li",
  "dl",
  "dt",
  "dd",
  // Tables
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "caption",
  "colgroup",
  "col",
  // Ruby & super/sub
  "ruby",
  "rt",
  "rp",
  "rb",
  "rtc",
  "sup",
  "sub",
  // Links & media
  "a",
  "img",
  "audio",
  "video",
  "source",
  "track",
  "figure",
  "figcaption",
]);

const VOID_TAGS = new Set(["br", "hr", "img", "wbr", "col", "source", "track"]);

/**
 * Dangerous elements whose entire inner contents must be dropped.
 */
const DROP_CONTENT_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "applet",
  "noscript",
  "template",
  "svg",
  "math",
  "title",
  "head",
  "textarea",
]);

const GLOBAL_ALLOWED_ATTRS = new Set(["dir", "lang", "title", "class", "style"]);

const TAG_ALLOWED_ATTRS: Readonly<Record<string, ReadonlySet<string>>> = {
  a: new Set(["href", "target", "rel"]),
  img: new Set(["src", "alt", "width", "height", "loading"]),
  audio: new Set(["src", "controls", "preload"]),
  video: new Set(["src", "poster", "controls", "width", "height", "preload"]),
  source: new Set(["src", "type"]),
  track: new Set(["src", "kind", "srclang", "label", "default"]),
  th: new Set(["colspan", "rowspan", "scope", "headers"]),
  td: new Set(["colspan", "rowspan", "headers"]),
  col: new Set(["span"]),
  colgroup: new Set(["span"]),
  ol: new Set(["start", "type", "reversed"]),
  li: new Set(["value"]),
};

const BOOLEAN_ATTRS = new Set(["controls", "reversed", "default"]);

const ALLOWED_STYLE_PROPERTIES = new Set([
  "color",
  "background-color",
  "font-weight",
  "font-style",
  "font-size",
  "font-family",
  "text-align",
  "text-decoration",
  "text-decoration-line",
  "text-decoration-color",
  "text-decoration-style",
  "vertical-align",
  "line-height",
  "letter-spacing",
  "white-space",
  "direction",
  "unicode-bidi",
  "margin",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "border",
  "border-width",
  "border-style",
  "border-color",
  "border-collapse",
  "width",
  "max-width",
  "height",
  "max-height",
  "list-style-type",
]);

const SAFE_LINK_SCHEME_PATTERN = /^(https?:|mailto:)/i;
const MEDIA_URI_PATTERN = /^openstudy-media:\/\/([A-Za-z0-9._-]+)$/;
const DATA_ATTR_NAME_PATTERN = /^data-[a-z0-9][a-z0-9._-]*$/;
const SAFE_DIR_VALUES = new Set(["ltr", "rtl", "auto"]);
const SAFE_CSS_FORBIDDEN_PATTERN =
  /url\s*\(|expression\s*\(|javascript:|vbscript:|data:|@import|behavior\s*:|-moz-binding|[\\{}<>]/i;

interface ParsedAttr {
  name: string;
  value: string;
  hasValue: boolean;
}

function stripControlAndWhitespace(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code > 0x20 && code !== 0x7f) {
      out += value[i];
    }
  }
  return out;
}

function sanitizeHref(raw: string): string | null {
  const decoded = decodeHtmlEntities(raw).trim();
  if (!decoded) {
    return null;
  }
  if (decoded.startsWith("#")) {
    return decoded;
  }
  const compact = stripControlAndWhitespace(decoded);
  if (SAFE_LINK_SCHEME_PATTERN.test(compact)) {
    return decoded;
  }
  return null;
}

function sanitizeMediaUri(raw: string): string | null {
  const decoded = decodeHtmlEntities(raw).trim();
  const match = MEDIA_URI_PATTERN.exec(decoded);
  if (!match) {
    return null;
  }
  return `${OPENSTUDY_MEDIA_SCHEME}${match[1]}`;
}

function sanitizeInlineStyle(raw: string): string | null {
  const decoded = decodeHtmlEntities(raw).replace(/\/\*[\s\S]*?\*\//g, "");
  const declarations = decoded.split(";");
  const safeParts: string[] = [];

  for (const decl of declarations) {
    const colonIndex = decl.indexOf(":");
    if (colonIndex === -1) {
      continue;
    }
    const prop = decl.slice(0, colonIndex).trim().toLowerCase();
    const val = decl.slice(colonIndex + 1).trim();
    if (!prop || !val) {
      continue;
    }
    if (!ALLOWED_STYLE_PROPERTIES.has(prop)) {
      continue;
    }
    if (SAFE_CSS_FORBIDDEN_PATTERN.test(val)) {
      continue;
    }
    safeParts.push(`${prop}: ${val}`);
  }

  return safeParts.length > 0 ? safeParts.join("; ") : null;
}

function parseTagAttributes(rawAttrs: string): ParsedAttr[] {
  const attrs: ParsedAttr[] = [];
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

    if (i < len && rawAttrs[i] === "=") {
      i += 1;
      while (i < len && /\s/.test(rawAttrs[i] ?? "")) {
        i += 1;
      }
      let value = "";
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
      attrs.push({ name, value, hasValue: true });
    } else {
      attrs.push({ name, value: "", hasValue: false });
    }
  }

  return attrs;
}

function sanitizeAttributes(tagName: string, rawAttrs: string): string {
  const parsed = parseTagAttributes(rawAttrs);
  const tagSpecific = TAG_ALLOWED_ATTRS[tagName];
  const seen = new Set<string>();
  const output: string[] = [];

  for (const attr of parsed) {
    const { name } = attr;
    if (seen.has(name)) {
      continue;
    }
    // Always drop event handlers regardless of allowlist
    if (name.startsWith("on")) {
      continue;
    }

    const isDataAttr = DATA_ATTR_NAME_PATTERN.test(name);
    const isAllowed =
      isDataAttr || GLOBAL_ALLOWED_ATTRS.has(name) || (tagSpecific?.has(name) ?? false);
    if (!isAllowed) {
      continue;
    }

    if (BOOLEAN_ATTRS.has(name)) {
      seen.add(name);
      output.push(name);
      continue;
    }

    const decodedVal = decodeHtmlEntities(attr.value);

    if (name === "style") {
      const safeStyle = sanitizeInlineStyle(attr.value);
      if (safeStyle) {
        seen.add(name);
        output.push(`style="${escapeHtmlAttribute(safeStyle)}"`);
      }
      continue;
    }

    if (name === "href") {
      const safeHref = sanitizeHref(attr.value);
      if (safeHref) {
        seen.add(name);
        output.push(`href="${escapeHtmlAttribute(safeHref)}"`);
      }
      continue;
    }

    if (name === "src" || name === "poster") {
      const safeMedia = sanitizeMediaUri(attr.value);
      if (safeMedia) {
        seen.add(name);
        output.push(`${name}="${escapeHtmlAttribute(safeMedia)}"`);
      }
      continue;
    }

    if (name === "dir") {
      const lowered = decodedVal.trim().toLowerCase();
      if (SAFE_DIR_VALUES.has(lowered)) {
        seen.add(name);
        output.push(`dir="${lowered}"`);
      }
      continue;
    }

    if (name === "target") {
      if (decodedVal.trim().toLowerCase() === "_blank") {
        seen.add(name);
        output.push('target="_blank"');
      }
      continue;
    }

    seen.add(name);
    output.push(`${name}="${escapeHtmlAttribute(decodedVal)}"`);
  }

  return output.length > 0 ? ` ${output.join(" ")}` : "";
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

/**
 * Pure-isomorphic HTML sanitizer for Rich Text / Cloze Text Note fields (ADR-0011).
 * Preserves allowlisted formatting, lists, tables, ruby, sup/sub, safe inline styles,
 * `openstudy-media://` media references, and `data-*` attributes; strips `<script>`,
 * `<iframe>`, `<style>`, `<svg>`, and all `on*` handlers.
 */
export function sanitizeNoteFieldHtml(html: string): string {
  if (!html) {
    return "";
  }

  const out: string[] = [];
  const openStack: string[] = [];
  let i = 0;
  const len = html.length;

  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      out.push(escapeHtmlText(decodeHtmlEntities(html.slice(i))));
      break;
    }

    if (lt > i) {
      out.push(escapeHtmlText(decodeHtmlEntities(html.slice(i, lt))));
    }

    // HTML comment
    if (html.startsWith("<!--", lt)) {
      const endComment = html.indexOf("-->", lt + 4);
      i = endComment === -1 ? len : endComment + 3;
      continue;
    }

    // DOCTYPE / declaration / CDATA / processing instruction
    if (html[lt + 1] === "!" || html[lt + 1] === "?") {
      const gt = html.indexOf(">", lt + 2);
      i = gt === -1 ? len : gt + 1;
      continue;
    }

    const gt = findTagEnd(html, lt + 1);
    if (gt === -1) {
      // Unterminated '<' -> treat as literal text
      out.push(escapeHtmlText(decodeHtmlEntities(html.slice(lt))));
      break;
    }

    const inside = html.slice(lt + 1, gt).trim();
    i = gt + 1;

    if (!inside) {
      continue;
    }

    // Closing tag
    if (inside.startsWith("/")) {
      const closeMatch = /^\/\s*([a-zA-Z][a-zA-Z0-9-]*)/.exec(inside);
      const closeTag = closeMatch?.[1]?.toLowerCase();
      if (!closeTag || !ALLOWED_TAGS.has(closeTag) || VOID_TAGS.has(closeTag)) {
        continue;
      }
      const stackIndex = openStack.lastIndexOf(closeTag);
      if (stackIndex !== -1) {
        while (openStack.length > stackIndex) {
          const popped = openStack.pop();
          if (popped) {
            out.push(`</${popped}>`);
          }
        }
      }
      continue;
    }

    // Opening tag
    const openMatch = /^([a-zA-Z][a-zA-Z0-9-]*)([\s\S]*)$/.exec(inside);
    if (!openMatch) {
      continue;
    }
    const tagName = (openMatch[1] ?? "").toLowerCase();
    const rawRest = openMatch[2] ?? "";
    const selfClosing = rawRest.trimEnd().endsWith("/");

    if (DROP_CONTENT_TAGS.has(tagName)) {
      if (!selfClosing) {
        const closePattern = new RegExp(`<\\/\\s*${tagName}\\b[^>]*>`, "i");
        const remaining = html.slice(i);
        const closeFound = closePattern.exec(remaining);
        i = closeFound ? i + closeFound.index + closeFound[0].length : len;
      }
      continue;
    }

    if (!ALLOWED_TAGS.has(tagName)) {
      // Unknown benign wrapper tag: drop tag itself, preserve children
      continue;
    }

    const attrSource = selfClosing ? rawRest.trimEnd().slice(0, -1) : rawRest;
    const safeAttrs = sanitizeAttributes(tagName, attrSource);

    if (VOID_TAGS.has(tagName)) {
      out.push(`<${tagName}${safeAttrs}>`);
    } else if (selfClosing) {
      out.push(`<${tagName}${safeAttrs}></${tagName}>`);
    } else {
      out.push(`<${tagName}${safeAttrs}>`);
      openStack.push(tagName);
    }
  }

  // Close any unclosed allowed tags
  while (openStack.length > 0) {
    const popped = openStack.pop();
    if (popped) {
      out.push(`</${popped}>`);
    }
  }

  return out.join("");
}

/**
 * Sanitizes all HTML-bearing fields (`rich_text`, `cloze_text`) of a Note's field map
 * according to its Note Type schema, leaving `plain_text` and `image_occlusion` untouched.
 */
export function sanitizeNoteFields(
  noteType: Pick<NoteType, "fields">,
  fields: Readonly<Record<string, string>>,
): Record<string, string> {
  const kindByName = new Map(noteType.fields.map((field) => [field.name, field.kind]));
  const result: Record<string, string> = {};

  for (const [name, value] of Object.entries(fields)) {
    const kind = kindByName.get(name);
    if (kind === "rich_text" || kind === "cloze_text") {
      result[name] = sanitizeNoteFieldHtml(value);
    } else {
      result[name] = value;
    }
  }

  return result;
}

const MEDIA_REF_GLOBAL_PATTERN = /openstudy-media:\/\/([A-Za-z0-9._-]+)/g;

export function extractMediaAssetIdsFromText(text: string): string[] {
  if (!text?.includes(OPENSTUDY_MEDIA_SCHEME)) {
    return [];
  }
  const seen = new Set<string>();
  const ids: string[] = [];
  const regex = new RegExp(MEDIA_REF_GLOBAL_PATTERN.source, "g");
  for (let match = regex.exec(text); match !== null; match = regex.exec(text)) {
    const id = match[1];
    if (id && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

export interface ExtractMediaAssetIdsInput {
  readonly htmlSnippets?: readonly string[];
  readonly cssSnippets?: readonly string[];
  readonly extraAssetIds?: readonly string[];
}

/**
 * Canonical deduplicated extractor for `openstudy-media://<mediaAssetId>` references
 * across Note HTML, `[sound:openstudy-media://...]`, CSS `url(...)`, and structured asset IDs (ADR-0011).
 */
export function extractMediaAssetIds(input: ExtractMediaAssetIdsInput): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];

  const add = (id: string) => {
    if (id && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  };

  for (const snippet of input.htmlSnippets ?? []) {
    for (const id of extractMediaAssetIdsFromText(snippet)) {
      add(id);
    }
  }
  for (const snippet of input.cssSnippets ?? []) {
    for (const id of extractMediaAssetIdsFromText(snippet)) {
      add(id);
    }
  }
  for (const id of input.extraAssetIds ?? []) {
    add(id);
  }

  return ids;
}
