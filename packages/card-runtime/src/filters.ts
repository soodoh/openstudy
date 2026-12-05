import { renderClozeField, renderClozeOnlyField } from "./cloze";
import { escapeHtmlText, stripHtmlToPlainText } from "./html-utils";
import { OPENSTUDY_MEDIA_SCHEME } from "./sanitize";
import type { AudioCue } from "./types";

const SOUND_TAG_PATTERN = /\[sound:([^\]]+)\]/gi;
const FURIGANA_PATTERN = / ?([^ >\t\n\r[]+?)\[([^\]]+)\]/g;
const MEDIA_URI_PREFIX_PATTERN = /^openstudy-media:\/\/([A-Za-z0-9._-]+)$/;

export const TYPE_INPUT_HTML =
  '<div class="openstudy-type-box"><input id="typeans" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-openstudy-type-input aria-label="Type your answer" /></div>';

export const TYPE_DIFF_SLOT_MARKER = "<!--openstudy:type-diff-slot-->";

export interface FilterValue {
  value: string;
  isHtml: boolean;
}

function transformOutsideHtmlTags(html: string, transformText: (text: string) => string): string {
  // Split preserving HTML tags and [sound:...] directives untouched
  const parts = html.split(/(<[^>]+>|\[sound:[^\]]+\])/gi);
  return parts
    .map((part) => {
      if (!part) {
        return "";
      }
      if (part.startsWith("<") && part.endsWith(">")) {
        return part;
      }
      if (/^\[sound:[^\]]+\]$/i.test(part)) {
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

/**
 * Extracts `[sound:...]` directives from rendered HTML into ordered AudioCue entries
 * and returns HTML with the raw `[sound:...]` tokens removed.
 */
export function extractAudioCues(html: string): { html: string; audio: AudioCue[] } {
  const audio: AudioCue[] = [];
  const cleaned = html.replace(SOUND_TAG_PATTERN, (_match, rawSrc: string) => {
    const src = rawSrc.trim();
    if (!src) {
      return "";
    }
    const mediaMatch = MEDIA_URI_PREFIX_PATTERN.exec(src);
    const mediaAssetId =
      mediaMatch?.[1] ??
      (src.startsWith(OPENSTUDY_MEDIA_SCHEME) ? src.slice(OPENSTUDY_MEDIA_SCHEME.length) : null);
    audio.push({
      index: audio.length,
      src,
      mediaAssetId,
    });
    return "";
  });

  return { html: cleaned, audio };
}

/**
 * Strips the front Type-in input box from rendered front HTML when substituting `{{FrontSide}}`
 * onto the back face so only the back diff `#typeans` appears.
 */
export function stripTypeInputFromFrontSide(frontHtml: string): string {
  return frontHtml.replace(
    /<div class="openstudy-type-box"><input\b[^>]*data-openstudy-type-input[^>]*\/?><\/div>/gi,
    "",
  );
}
