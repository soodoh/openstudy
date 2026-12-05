import type { StudyDay } from "../models";

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "\u2026",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
  darr: "\u2193",
};

const STUDY_DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

function decodeHtmlEntitiesForSearch(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const codePoint = Number.parseInt(entity.slice(2), 16);
      if (Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
        return String.fromCodePoint(codePoint);
      }
      return full;
    }
    if (entity.startsWith("#")) {
      const codePoint = Number.parseInt(entity.slice(1), 10);
      if (Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
        return String.fromCodePoint(codePoint);
      }
      return full;
    }
    const mapped = NAMED_HTML_ENTITIES[entity.toLowerCase()];
    return mapped ?? full;
  });
}

/**
 * Strips HTML markup, comments, script/style blocks, `[sound:...]` tags, and `{{cN::...}}`
 * cloze syntax into normalized lowercase searchable plain text.
 */
export function normalizeSearchText(raw: string): string {
  if (!raw) {
    return "";
  }
  const withoutComments = raw.replace(/<!--[\s\S]*?-->/g, " ");
  const withoutScriptsAndStyles = withoutComments
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, " ");
  const withoutSoundTags = withoutScriptsAndStyles.replace(/\[sound:[^\]]*\]/gi, " ");
  const withoutClozeWrappers = withoutSoundTags.replace(
    /\{\{c\d+::([\s\S]*?)\}\}/gi,
    (_full, inner: string) => inner.replace(/::/g, " "),
  );
  const withTagSpaces = withoutClozeWrappers
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/?(?:p|div|li|tr|td|th|h[1-6]|blockquote|pre|ul|ol|table)\b[^>]*>/gi, " ")
    .replace(/<[^>]+>/g, "");
  const decoded = decodeHtmlEntitiesForSearch(withTagSpaces);
  return decoded
    .normalize("NFKC")
    .replace(/[\u00a0\s]+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * Computes signed calendar day difference (`toDay - fromDay`) between canonical `YYYY-MM-DD` Study Days.
 * Returns `null` if either Study Day is malformed.
 */
export function diffStudyDayCalendar(fromDay: StudyDay, toDay: StudyDay): number | null {
  const fromMatch = STUDY_DAY_PATTERN.exec(fromDay);
  const toMatch = STUDY_DAY_PATTERN.exec(toDay);
  if (!fromMatch || !toMatch) {
    return null;
  }
  const fromUtc = Date.UTC(Number(fromMatch[1]), Number(fromMatch[2]) - 1, Number(fromMatch[3]));
  const toUtc = Date.UTC(Number(toMatch[1]), Number(toMatch[2]) - 1, Number(toMatch[3]));
  return Math.round((toUtc - fromUtc) / MS_PER_DAY);
}
