import {
  escapeHtmlAttribute,
  formatMediaAssetUri,
  isValidMediaAssetId,
  OPENSTUDY_MEDIA_SCHEME,
  sanitizeNoteFieldHtml,
  stripHtmlToPlainText,
} from "@openstudy/card-runtime";
import { isAllowedMediaMimeType, normalizeMediaMimeType } from "@openstudy/domain";

const CLOZE_HEADER_PATTERN = /^\{\{[cC]([1-9]\d*(?:\s*,\s*[1-9]\d*)*)::/;
const CLOZE_ORDINAL_SCAN_PATTERN = /\{\{[cC]([1-9]\d*(?:\s*,\s*[1-9]\d*)*)::/g;
const SOUND_CUE_PATTERN = /\[sound:openstudy-media:\/\/([A-Za-z0-9][A-Za-z0-9._-]{0,127})\]/gi;
const LATEX_BEGIN_ENV_PATTERN = /^\\begin\{([A-Za-z*]+)\}/;

export interface ClozeTextRange {
  readonly start: number;
  readonly end: number;
  readonly ordinals: readonly number[];
  readonly label: string;
  readonly depth: number;
}

export interface SoundCueTextRange {
  readonly start: number;
  readonly end: number;
  readonly mediaAssetId: string;
}

export type UploadableMediaCategory = "image" | "audio" | "video";

export type ClassifyMediaFileResult =
  | {
      readonly ok: true;
      readonly category: UploadableMediaCategory;
      readonly mimeType: string;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

/**
 * Normalizes TipTap / Raw HTML field output through the canonical sanitizer and collapses
 * visually empty TipTap paragraph wrappers (`<p></p>`, `<p><br></p>`) to `""`.
 */
export function normalizeEditorHtml(rawHtml: string): string {
  const sanitized = sanitizeNoteFieldHtml(rawHtml);
  if (!sanitized) {
    return "";
  }
  const hasStructuralElement = /<(?:img|audio|video|table|hr)\b/i.test(sanitized);
  if (!hasStructuralElement) {
    const plain = stripHtmlToPlainText(sanitized).replaceAll("\u00a0", " ").trim();
    if (plain.length === 0) {
      return "";
    }
  }
  return sanitized;
}

function findMaxClozeOrdinal(source: string): number {
  let maxOrdinal = 0;
  CLOZE_ORDINAL_SCAN_PATTERN.lastIndex = 0;
  for (const match of source.matchAll(CLOZE_ORDINAL_SCAN_PATTERN)) {
    const group = match[1];
    if (!group) {
      continue;
    }
    for (const part of group.split(",")) {
      const parsed = Number.parseInt(part.trim(), 10);
      if (Number.isSafeInteger(parsed) && parsed > maxOrdinal) {
        maxOrdinal = parsed;
      }
    }
  }
  return maxOrdinal;
}

/**
 * Returns the next sequential cloze ordinal for a field (`maxOrdinal + 1`, or `1` if none exist).
 */
export function findNextClozeOrdinal(source: string): number {
  return findMaxClozeOrdinal(source) + 1;
}

/**
 * Returns the highest existing cloze ordinal in a field (or `1` if none exist),
 * matching Anki's "same ordinal" shortcut (`Cmd/Ctrl+Shift+Alt+C`).
 */
export function findCurrentClozeOrdinal(source: string): number {
  const max = findMaxClozeOrdinal(source);
  return max > 0 ? max : 1;
}

export function wrapTextInCloze(selectedText: string, ordinal: number, hint?: string): string {
  const safeOrdinal = Number.isSafeInteger(ordinal) && ordinal >= 1 ? ordinal : 1;
  const trimmedHint = hint?.trim();
  if (trimmedHint) {
    return `{{c${safeOrdinal}::${selectedText}::${trimmedHint}}}`;
  }
  return `{{c${safeOrdinal}::${selectedText}}}`;
}

type MathDelimiter = "\\)" | "\\]" | `\\end{${string}}` | null;

function matchLatexBeginEnv(
  source: string,
  index: number,
): { endToken: `\\end{${string}}`; length: number } | null {
  if (!source.startsWith("\\begin{", index)) {
    return null;
  }
  const match = LATEX_BEGIN_ENV_PATTERN.exec(source.slice(index));
  const envName = match?.[1];
  if (!envName) {
    return null;
  }
  return {
    endToken: `\\end{${envName}}`,
    length: match[0].length,
  };
}

function scanClozeRangesRecursive(
  source: string,
  startIndex: number,
  endLimit: number,
  depth: number,
  outerMathDelimiter: MathDelimiter,
  out: ClozeTextRange[],
): void {
  let i = startIndex;
  let mathDelimiter: MathDelimiter = outerMathDelimiter;

  while (i < endLimit) {
    if (mathDelimiter !== null) {
      if (source.startsWith(mathDelimiter, i)) {
        i += mathDelimiter.length;
        mathDelimiter = null;
        continue;
      }
    } else if (source.startsWith("\\(", i)) {
      mathDelimiter = "\\)";
      i += 2;
      continue;
    } else if (source.startsWith("\\[", i)) {
      mathDelimiter = "\\]";
      i += 2;
      continue;
    } else {
      const env = matchLatexBeginEnv(source, i);
      if (env) {
        mathDelimiter = env.endToken;
        i += env.length;
        continue;
      }
    }

    if (source[i] === "{" && source[i + 1] === "{") {
      const match = CLOZE_HEADER_PATTERN.exec(source.slice(i, endLimit));
      if (match?.[1]) {
        const ordinals: number[] = [];
        const seen = new Set<number>();
        for (const part of match[1].split(",")) {
          const num = Number.parseInt(part.trim(), 10);
          if (Number.isSafeInteger(num) && num >= 1 && !seen.has(num)) {
            seen.add(num);
            ordinals.push(num);
          }
        }
        const contentStart = i + match[0].length;
        const closingEnd = findClozeClosingEnd(source, contentStart, endLimit, mathDelimiter);
        if (closingEnd !== -1 && ordinals.length > 0) {
          out.push({
            start: i,
            end: closingEnd,
            ordinals,
            label: `c${ordinals.join(",")}`,
            depth,
          });
          // Recursively discover nested clozes inside the content span
          scanClozeRangesRecursive(
            source,
            contentStart,
            closingEnd - 2,
            depth + 1,
            mathDelimiter,
            out,
          );
          i = closingEnd;
          continue;
        }
      }
    }

    i += 1;
  }
}

function findClozeClosingEnd(
  source: string,
  contentStart: number,
  endLimit: number,
  outerMathDelimiter: MathDelimiter,
): number {
  let i = contentStart;
  let nestedClozes = 0;
  let mathDelimiter: MathDelimiter = outerMathDelimiter;
  let mathBraceDepth = 0;

  while (i < endLimit) {
    if (mathDelimiter !== null) {
      if (source.startsWith(mathDelimiter, i)) {
        i += mathDelimiter.length;
        mathDelimiter = null;
        mathBraceDepth = 0;
        continue;
      }
      if (source[i] === "\\" && i + 1 < endLimit) {
        i += 2;
        continue;
      }
      if (source[i] === "{") {
        if (source[i + 1] === "{" && CLOZE_HEADER_PATTERN.test(source.slice(i, endLimit))) {
          nestedClozes += 1;
          i += 2;
          continue;
        }
        mathBraceDepth += 1;
        i += 1;
        continue;
      }
      if (source[i] === "}") {
        if (mathBraceDepth > 0) {
          mathBraceDepth -= 1;
          i += 1;
          continue;
        }
        if (source[i + 1] === "}") {
          if (nestedClozes > 0) {
            nestedClozes -= 1;
            i += 2;
            continue;
          }
          return i + 2;
        }
      }
      i += 1;
      continue;
    }

    if (source.startsWith("\\(", i)) {
      mathDelimiter = "\\)";
      mathBraceDepth = 0;
      i += 2;
      continue;
    }
    if (source.startsWith("\\[", i)) {
      mathDelimiter = "\\]";
      mathBraceDepth = 0;
      i += 2;
      continue;
    }
    const env = matchLatexBeginEnv(source, i);
    if (env) {
      mathDelimiter = env.endToken;
      mathBraceDepth = 0;
      i += env.length;
      continue;
    }

    if (source[i] === "{" && source[i + 1] === "{") {
      if (CLOZE_HEADER_PATTERN.test(source.slice(i, endLimit))) {
        nestedClozes += 1;
        i += 2;
        continue;
      }
    }

    if (source[i] === "}" && source[i + 1] === "}") {
      if (nestedClozes > 0) {
        nestedClozes -= 1;
        i += 2;
        continue;
      }
      return i + 2;
    }

    i += 1;
  }

  return -1;
}

/**
 * Finds all cloze deletion spans in a text block, handling nested clozes and MathJax braces
 * so ProseMirror can render visual cloze chips without altering canonical `{{cN::...}}` text.
 */
export function findClozeRangesInText(text: string): ClozeTextRange[] {
  if (!text?.includes("{{")) {
    return [];
  }
  const out: ClozeTextRange[] = [];
  scanClozeRangesRecursive(text, 0, text.length, 0, null, out);
  return out;
}

/**
 * Finds canonical `[sound:openstudy-media://<id>]` spans in a text block for visual media chips.
 */
export function findSoundCueRangesInText(text: string): SoundCueTextRange[] {
  if (!text?.includes(OPENSTUDY_MEDIA_SCHEME)) {
    return [];
  }
  const ranges: SoundCueTextRange[] = [];
  SOUND_CUE_PATTERN.lastIndex = 0;
  for (const match of text.matchAll(SOUND_CUE_PATTERN)) {
    const id = match[1];
    const index = match.index;
    if (!id || index === undefined || !isValidMediaAssetId(id)) {
      continue;
    }
    ranges.push({
      start: index,
      end: index + match[0].length,
      mediaAssetId: id,
    });
  }
  return ranges;
}

const EXTENSION_MIME_FALLBACKS: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  wav: "audio/wav",
  flac: "audio/flac",
  aac: "audio/aac",
  mp4: "video/mp4",
  webm: "video/webm",
  ogv: "video/ogg",
};

function inferMimeType(rawType: string, filename: string): string {
  const normalized = normalizeMediaMimeType(rawType);
  if (normalized) {
    return normalized;
  }
  const dot = filename.lastIndexOf(".");
  if (dot !== -1 && dot < filename.length - 1) {
    const ext = filename.slice(dot + 1).toLowerCase();
    return EXTENSION_MIME_FALLBACKS[ext] ?? "";
  }
  return "";
}

/**
 * Validates whether a pasted, dropped, or picked file is an allowed image, audio, or video
 * Media Asset (excluding SVG and font files for Note field insertion).
 */
export function classifyUploadableMediaFile(file: {
  readonly type: string;
  readonly name: string;
}): ClassifyMediaFileResult {
  const mimeType = inferMimeType(file.type, file.name);
  if (!mimeType || !isAllowedMediaMimeType(mimeType)) {
    return {
      ok: false,
      error: `Unsupported file type "${file.type || file.name}". Upload raster images (PNG, JPEG, GIF, WebP, AVIF, BMP), audio, or video.`,
    };
  }
  if (mimeType.startsWith("image/")) {
    return { ok: true, category: "image", mimeType };
  }
  if (mimeType.startsWith("audio/")) {
    return { ok: true, category: "audio", mimeType };
  }
  if (mimeType.startsWith("video/")) {
    return { ok: true, category: "video", mimeType };
  }
  return {
    ok: false,
    error: `File type "${mimeType}" cannot be inserted into a Note field. Upload an image, audio, or video file.`,
  };
}

export function formatUploadedMediaSnippet(input: {
  readonly mediaAssetId: string;
  readonly mimeType: string;
  readonly originalFilename?: string;
}): string {
  const uri = formatMediaAssetUri(input.mediaAssetId);
  const normalizedMime = normalizeMediaMimeType(input.mimeType);
  if (normalizedMime?.startsWith("image/")) {
    const alt = escapeHtmlAttribute(input.originalFilename?.trim() || "Image");
    return `<img src="${escapeHtmlAttribute(uri)}" alt="${alt}">`;
  }
  return `[sound:${uri}]`;
}

export function insertMathJaxDelimiters(
  selectedText: string,
  mode: "inline" | "display",
): { readonly text: string; readonly cursorOffsetFromEnd: number } {
  const open = mode === "display" ? "\\[" : "\\(";
  const close = mode === "display" ? "\\]" : "\\)";
  if (selectedText.length > 0) {
    return {
      text: `${open}${selectedText}${close}`,
      cursorOffsetFromEnd: 0,
    };
  }
  return {
    text: `${open}${close}`,
    cursorOffsetFromEnd: close.length,
  };
}
