const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "\u2026",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
  darr: "\u2193",
};

export function escapeHtmlText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function escapeHtmlAttribute(value: string): string {
  return escapeHtmlText(value).replaceAll('"', "&quot;");
}

export function decodeHtmlEntities(value: string): string {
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
    const mapped = NAMED_ENTITIES[entity.toLowerCase()];
    return mapped ?? full;
  });
}

/**
 * Strips HTML tags and comments to plain text, normalizing `<br>` and block endings
 * to spaces/newlines where appropriate and decoding HTML entities.
 */
export function stripHtmlToPlainText(html: string): string {
  if (!html) {
    return "";
  }
  const withoutComments = html.replace(/<!--[\s\S]*?-->/g, "");
  const withoutScriptsAndStyles = withoutComments
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, "");
  const withLineBreaks = withoutScriptsAndStyles.replace(/<br\s*\/?>/gi, "\n");
  const withoutTags = withLineBreaks.replace(/<[^>]+>/g, "");
  return decodeHtmlEntities(withoutTags).replace(/\u00a0/g, " ");
}

export interface ParsedHtmlAttribute {
  readonly name: string;
  readonly value: string;
  readonly hasValue: boolean;
  readonly valueStart: number;
  readonly valueEnd: number;
}

export function findHtmlTagEnd(html: string, startIndex: number): number {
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

export function parseHtmlTagAttributes(rawAttrs: string): ParsedHtmlAttribute[] {
  const attrs: ParsedHtmlAttribute[] = [];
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
      const valueStart = i;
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
      attrs.push({ name, value, hasValue: true, valueStart, valueEnd: i });
    } else {
      attrs.push({ name, value: "", hasValue: false, valueStart: i, valueEnd: i });
    }
  }

  return attrs;
}
