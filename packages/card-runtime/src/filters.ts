import { renderClozeField, renderClozeOnlyField } from "./cloze";
import {
  decodeHtmlEntities,
  escapeHtmlAttribute,
  escapeHtmlText,
  stripHtmlToPlainText,
} from "./html-utils";
import { OPENSTUDY_MEDIA_SCHEME, parseMediaAssetUri } from "./media-references";
import type { AudioCue, SoundAudioCue, TtsAudioCue } from "./types";

const SOUND_TAG_PATTERN = /\[sound:([^\]]+)\]/gi;
const ANKI_TTS_TAG_PATTERN = /\[anki:tts(?:\s+([^\]]*))?\]([\s\S]*?)\[\/anki:tts\]/gi;
const COMBINED_AV_TAG_PATTERN =
  /\[sound:([^\]]+)\]|\[anki:tts(?:\s+([^\]]*))?\]([\s\S]*?)\[\/anki:tts\]/gi;
const FURIGANA_PATTERN = / ?([^ >\t\n\r[]+?)\[([^\]]+)\]/g;
const VIDEO_FILE_EXTENSION_PATTERN = /\.(mp4|m4v|webm|ogv|mov)(?:[?#].*)?$/i;

export const TYPE_INPUT_HTML =
  '<div class="openstudy-type-box"><input id="typeans" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-openstudy-type-input aria-label="Type your answer" /></div>';

export const TYPE_DIFF_SLOT_MARKER = "<!--openstudy:type-diff-slot-->";

export interface FilterValue {
  value: string;
  isHtml: boolean;
}

function transformOutsideHtmlTags(html: string, transformText: (text: string) => string): string {
  // Split preserving HTML tags, [sound:...], and [anki:tts ...]...[/anki:tts] directives untouched
  const parts = html.split(/(<[^>]+>|\[sound:[^\]]+\]|\[\/?anki:tts(?:\s+[^\]]*)?\])/gi);
  return parts
    .map((part) => {
      if (!part) {
        return "";
      }
      if (part.startsWith("<") && part.endsWith(">")) {
        return part;
      }
      if (/^\[sound:[^\]]+\]$/i.test(part) || /^\[\/?anki:tts(?:\s+[^\]]*)?\]$/i.test(part)) {
        return part;
      }
      return transformText(part);
    })
    .join("");
}

function applyFuriganaMode(input: FilterValue, mode: "furigana" | "kanji" | "kana"): FilterValue {
  const source = input.isHtml ? input.value : escapeHtmlText(input.value);
  const transformed = transformOutsideHtmlTags(source, (segment) =>
    segment.replace(FURIGANA_PATTERN, (_full, base: string, reading: string) => {
      if (mode === "kanji") {
        return base;
      }
      if (mode === "kana") {
        return reading;
      }
      return `<ruby>${base}<rt>${reading}</rt></ruby>`;
    }),
  );
  return { value: transformed, isHtml: true };
}

function applyTextFilter(input: FilterValue): FilterValue {
  const plain = input.isHtml ? stripHtmlToPlainText(input.value) : input.value;
  return { value: plain, isHtml: false };
}

function applyHintFilter(input: FilterValue, fieldName: string): FilterValue {
  const rendered = input.isHtml ? input.value : escapeHtmlText(input.value);
  const checkText = input.isHtml ? stripHtmlToPlainText(input.value).trim() : input.value.trim();
  if (!checkText && !/<(img|audio|video|svg|ruby)\b/i.test(rendered)) {
    return { value: "", isHtml: true };
  }
  const safeLabel = escapeHtmlText(`Show ${fieldName}`);
  return {
    value: `<span class="openstudy-hint" data-openstudy-hint><button type="button" class="hint" data-openstudy-hint-toggle aria-expanded="false">${safeLabel}</button><span class="hint-content" data-openstudy-hint-content hidden>${rendered}</span></span>`,
    isHtml: true,
  };
}

export interface TypeFilterAnalysis {
  readonly isTypeFilter: boolean;
  readonly ignoreCase: boolean;
  readonly ignoreCombining: boolean;
  readonly remainingFilters: readonly string[];
}

/**
 * Inspects a filter chain (left-to-right order from `{{f2:f1:Field}}`) for `type:` plus `nc:`/`ci:` modifiers.
 */
export function analyzeTypeFilters(filters: readonly string[]): TypeFilterAnalysis {
  const lowered = filters.map((f) => f.toLowerCase());
  const hasType = lowered.includes("type");
  if (!hasType) {
    return {
      isTypeFilter: false,
      ignoreCase: false,
      ignoreCombining: false,
      remainingFilters: filters,
    };
  }

  let ignoreCase = false;
  let ignoreCombining = false;
  const remaining: string[] = [];

  for (const filter of filters) {
    const low = filter.toLowerCase();
    if (low === "type") {
      continue;
    }
    if (low === "ci") {
      ignoreCase = true;
      continue;
    }
    if (low === "nc") {
      ignoreCombining = true;
      continue;
    }
    remaining.push(filter);
  }

  return {
    isTypeFilter: true,
    ignoreCase,
    ignoreCombining,
    remainingFilters: remaining,
  };
}

export interface ClozeFilterContext {
  readonly activeOrdinal: number;
  readonly side: "front" | "back";
}

/**
 * Applies non-type filters right-to-left (`{{f2:f1:Field}}` applies `f1`, then `f2`).
 */
export function applyFilterChain(
  initial: FilterValue,
  filters: readonly string[],
  fieldName: string,
  clozeContext?: ClozeFilterContext,
): FilterValue {
  let current = initial;

  for (let i = filters.length - 1; i >= 0; i -= 1) {
    const filter = (filters[i] ?? "").toLowerCase();
    if (filter === "text") {
      current = applyTextFilter(current);
    } else if (filter === "furigana") {
      current = applyFuriganaMode(current, "furigana");
    } else if (filter === "kanji") {
      current = applyFuriganaMode(current, "kanji");
    } else if (filter === "kana") {
      current = applyFuriganaMode(current, "kana");
    } else if (filter === "hint") {
      current = applyHintFilter(current, fieldName);
    } else if (filter === "cloze" && clozeContext) {
      current = {
        value: renderClozeField(
          current.value,
          current.isHtml,
          clozeContext.activeOrdinal,
          clozeContext.side,
        ),
        isHtml: true,
      };
    } else if (filter === "cloze-only" && clozeContext) {
      current = {
        value: renderClozeOnlyField(
          current.value,
          current.isHtml,
          clozeContext.activeOrdinal,
          clozeContext.side,
        ),
        isHtml: true,
      };
    }
    // Unknown filters are safely ignored (pass-through) for forward compatibility
  }

  return current;
}

export function renderFilterValueToHtml(val: FilterValue): string {
  return val.isHtml ? val.value : escapeHtmlText(val.value);
}

export interface TtsTagOptions {
  readonly lang: string;
  readonly voices: readonly string[];
  readonly speed: number;
}

export interface TtsFilterAnalysis {
  readonly isTtsFilter: boolean;
  readonly options: TtsTagOptions | null;
  readonly remainingFilters: readonly string[];
}

function normalizeTtsLang(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return "";
  }
  return trimmed.replaceAll("_", "-");
}

function parseTtsSpeed(raw: string | undefined): number {
  if (!raw) {
    return 1;
  }
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return 1;
  }
  return Math.min(10, Math.max(0.1, parsed));
}

function parseTtsVoices(raw: string | undefined): string[] {
  if (!raw) {
    return [];
  }
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function tokenizeTtsParams(raw: string): string[] {
  const decoded = decodeHtmlEntities(raw).trim();
  if (!decoded) {
    return [];
  }
  const tokens: string[] = [];
  let current = "";
  let quote: string | null = null;

  for (let i = 0; i < decoded.length; i += 1) {
    const ch = decoded[i] ?? "";
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }

  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

export function parseTtsOptions(rawParams: string | undefined): TtsTagOptions {
  const tokens = tokenizeTtsParams(rawParams ?? "");
  let lang = "";
  let voices: string[] = [];
  let speed = 1;

  for (const token of tokens) {
    const eqIndex = token.indexOf("=");
    if (eqIndex !== -1) {
      const key = token.slice(0, eqIndex).trim().toLowerCase();
      const val = token.slice(eqIndex + 1).trim();
      if (key === "lang") {
        lang = normalizeTtsLang(val);
      } else if (key === "voices") {
        voices = parseTtsVoices(val);
      } else if (key === "speed") {
        speed = parseTtsSpeed(val);
      }
      continue;
    }

    if (!lang) {
      lang = normalizeTtsLang(token);
    }
  }

  return { lang, voices, speed };
}

/**
 * Inspects a filter chain for an Anki `tts ...` filter (e.g. `{{tts en_US voices=... speed=0.85:Field}}`).
 */
export function analyzeTtsFilters(filters: readonly string[]): TtsFilterAnalysis {
  let matchedOptions: TtsTagOptions | null = null;
  const remaining: string[] = [];

  for (const filter of filters) {
    const trimmed = filter.trim();
    if (/^tts(?:\s+|$)/i.test(trimmed)) {
      const paramStr = trimmed.slice(3).trim();
      matchedOptions = parseTtsOptions(paramStr);
      continue;
    }
    remaining.push(filter);
  }

  return {
    isTtsFilter: matchedOptions !== null,
    options: matchedOptions,
    remainingFilters: remaining,
  };
}

/**
 * Strips `[sound:...]` and `[anki:tts ...]...[/anki:tts]` directives from HTML/text.
 */
export function stripAvDirectives(input: string): string {
  return input.replace(SOUND_TAG_PATTERN, "").replace(ANKI_TTS_TAG_PATTERN, "");
}

/**
 * Computes speakable plain text for a TTS cue from filtered HTML/text.
 */
export function extractSpeakableTtsText(val: FilterValue): string {
  const withoutAv = stripAvDirectives(val.value);
  const plain = val.isHtml ? stripHtmlToPlainText(withoutAv) : withoutAv;
  return plain.replace(/\s+/g, " ").trim();
}

/**
 * Serializes a resolved `{{tts ...:Field}}` filter into an inline `[anki:tts ...]` directive
 * so it is extracted in document order alongside `[sound:]` and explicit `[anki:tts]` tags.
 */
export function serializeAnkiTtsDirective(options: TtsTagOptions, text: string): string {
  const trimmed = text.trim();
  if (!trimmed) {
    return "";
  }
  const attrs: string[] = [];
  if (options.lang) {
    attrs.push(`lang="${escapeHtmlAttribute(options.lang)}"`);
  }
  if (options.voices.length > 0) {
    attrs.push(`voices="${escapeHtmlAttribute(options.voices.join(","))}"`);
  }
  if (options.speed !== 1) {
    attrs.push(`speed="${options.speed}"`);
  }
  const attrSegment = attrs.length > 0 ? ` ${attrs.join(" ")}` : "";
  return `[anki:tts${attrSegment}]${escapeHtmlText(trimmed)}[/anki:tts]`;
}

export interface ExtractAudioCuesOptions {
  readonly mediaMimeTypes?: Readonly<Record<string, string>>;
}

function isVideoSoundTarget(
  src: string,
  mediaAssetId: string | null,
  mediaMimeTypes: Readonly<Record<string, string>> | undefined,
): boolean {
  if (mediaAssetId) {
    const mime = mediaMimeTypes?.[mediaAssetId]?.trim().toLowerCase();
    if (mime) {
      return mime.startsWith("video/");
    }
    return VIDEO_FILE_EXTENSION_PATTERN.test(mediaAssetId);
  }
  return VIDEO_FILE_EXTENSION_PATTERN.test(src);
}

function renderInlineVideoHtml(src: string, mediaAssetId: string | null): string {
  const safeSrc = escapeHtmlAttribute(src);
  const mediaIdAttr = mediaAssetId
    ? ` data-openstudy-media-id="${escapeHtmlAttribute(mediaAssetId)}"`
    : "";
  return `<video class="openstudy-inline-video" controls playsinline preload="metadata" src="${safeSrc}"${mediaIdAttr}></video>`;
}

function renderReplayTriggerHtml(index: number, kind: "sound" | "tts"): string {
  const clipNumber = index + 1;
  const label = kind === "tts" ? `TTS ${clipNumber}` : `Audio ${clipNumber}`;
  const ariaLabel = kind === "tts" ? `Replay speech ${clipNumber}` : `Replay audio ${clipNumber}`;
  return `<button type="button" class="openstudy-audio-replay" data-openstudy-audio-index="${index}" data-openstudy-audio-kind="${kind}" aria-label="${escapeHtmlAttribute(ariaLabel)}"><span class="openstudy-audio-replay-icon" aria-hidden="true">&#9654;</span><span class="openstudy-audio-replay-label">${escapeHtmlText(label)}</span></button>`;
}

/**
 * Extracts `[sound:...]` audio directives and `[anki:tts ...]...[/anki:tts]` tags from rendered
 * HTML in document order into host-owned `AudioCue` entries, rendering accessible in-frame
 * replay trigger buttons for audio/TTS cues and inline `<video controls>` elements for `video/*`
 * `[sound:]` Media Assets.
 */
export function extractAudioCues(
  html: string,
  options?: ExtractAudioCuesOptions,
): { html: string; audio: AudioCue[] } {
  const audio: AudioCue[] = [];
  const mediaMimeTypes = options?.mediaMimeTypes;

  const cleaned = html.replace(
    COMBINED_AV_TAG_PATTERN,
    (
      _match,
      rawSoundSrc: string | undefined,
      rawTtsParams: string | undefined,
      rawTtsBody: string | undefined,
    ) => {
      if (rawSoundSrc !== undefined) {
        const src = decodeHtmlEntities(rawSoundSrc).trim();
        if (!src) {
          return "";
        }
        const mediaAssetId =
          parseMediaAssetUri(src) ??
          (src.startsWith(OPENSTUDY_MEDIA_SCHEME)
            ? src.slice(OPENSTUDY_MEDIA_SCHEME.length)
            : null);

        if (isVideoSoundTarget(src, mediaAssetId, mediaMimeTypes)) {
          return renderInlineVideoHtml(src, mediaAssetId);
        }

        const cueIndex = audio.length;
        const soundCue: SoundAudioCue = {
          kind: "sound",
          index: cueIndex,
          src,
          mediaAssetId,
        };
        audio.push(soundCue);
        return renderReplayTriggerHtml(cueIndex, "sound");
      }

      const ttsOptions = parseTtsOptions(rawTtsParams);
      const speakable = stripHtmlToPlainText(rawTtsBody ?? "")
        .replace(/\s+/g, " ")
        .trim();
      if (!speakable) {
        return "";
      }
      const cueIndex = audio.length;
      const ttsCue: TtsAudioCue = {
        kind: "tts",
        index: cueIndex,
        text: speakable,
        lang: ttsOptions.lang,
        voices: ttsOptions.voices,
        speed: ttsOptions.speed,
      };
      audio.push(ttsCue);
      return renderReplayTriggerHtml(cueIndex, "tts");
    },
  );

  return { html: cleaned, audio };
}

/**
 * Strips front-only interactive controls (Type-in `<input>` box and Front audio replay trigger
 * buttons) when substituting `{{FrontSide}}` onto the Back face so Back's diff `#typeans`
 * and Back's own audio cue indices never collide with Front controls.
 */
export function stripTypeInputFromFrontSide(frontHtml: string): string {
  return frontHtml
    .replace(
      /<div class="openstudy-type-box"><input\b[^>]*data-openstudy-type-input[^>]*\/?><\/div>/gi,
      "",
    )
    .replace(/<button\b[^>]*data-openstudy-audio-index="[^"]*"[^>]*>[\s\S]*?<\/button>/gi, "");
}
