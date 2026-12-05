import type { CardTemplate, Note, NoteType } from "@openstudy/domain";
import { escapeHtmlText, stripHtmlToPlainText } from "./html-utils";
import { isFieldNonEmpty, lookupNoteField, parseTemplate, type TemplateNode } from "./mustache";
import type { CardSpec } from "./types";

const CLOZE_HEADER_PATTERN = /^\{\{[cC]([1-9]\d*(?:\s*,\s*[1-9]\d*)*)::/;
const CLOZE_GENERATION_KEY_PATTERN = /^c([1-9]\d*)$/;
const CLOZE_ORDINAL_SECTION_PATTERN = /^c([1-9]\d*)$/i;

export type ClozeAstNode =
  | { readonly type: "text"; readonly value: string }
  | {
      readonly type: "cloze";
      readonly ordinals: readonly number[];
      readonly children: readonly ClozeAstNode[];
      readonly rawContent: string;
      readonly hint: string | null;
      readonly inMathJax: boolean;
    };

export function formatClozeGenerationKey(ordinal: number): string {
  return `c${ordinal}`;
}

export function parseClozeGenerationKey(generationKey: string): number | null {
  const match = CLOZE_GENERATION_KEY_PATTERN.exec(generationKey);
  if (!match?.[1]) {
    return null;
  }
  const ordinal = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(ordinal) && ordinal >= 1 ? ordinal : null;
}

export function parseClozeOrdinalFieldName(fieldName: string): number | null {
  const match = CLOZE_ORDINAL_SECTION_PATTERN.exec(fieldName.trim());
  if (!match?.[1]) {
    return null;
  }
  const ordinal = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(ordinal) && ordinal >= 1 ? ordinal : null;
}

export function getPrimaryClozeTemplate(noteType: NoteType): CardTemplate | null {
  if (noteType.cardTemplates.length === 0) {
    return null;
  }
  const sorted = [...noteType.cardTemplates].sort((a, b) => a.ordinal - b.ordinal);
  return sorted[0] ?? null;
}

export function formatClozeCardDisplayName(templateName: string, ordinal: number): string {
  return `${templateName} ${ordinal}`;
}

type MathDelimiter = "\\)" | "\\]" | `\\end{${string}}` | null;

const LATEX_BEGIN_ENV_PATTERN = /^\\begin\{([A-Za-z*]+)\}/;

function matchLatexBeginEnvironment(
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

function matchClozeHeader(
  source: string,
  index: number,
): { ordinals: number[]; contentStart: number } | null {
  if (source[index] !== "{" || source[index + 1] !== "{") {
    return null;
  }
  const ch = source[index + 2];
  if (ch !== "c" && ch !== "C") {
    return null;
  }
  const match = CLOZE_HEADER_PATTERN.exec(source.slice(index));
  if (!match?.[1]) {
    return null;
  }
  const seen = new Set<number>();
  const ordinals: number[] = [];
  for (const part of match[1].split(",")) {
    const num = Number.parseInt(part.trim(), 10);
    if (Number.isSafeInteger(num) && num >= 1 && !seen.has(num)) {
      seen.add(num);
      ordinals.push(num);
    }
  }
  if (ordinals.length === 0) {
    return null;
  }
  return {
    ordinals,
    contentStart: index + match[0].length,
  };
}

interface ParsedClozeSpan {
  readonly node: Extract<ClozeAstNode, { type: "cloze" }>;
  readonly nextIndex: number;
}

function tryParseClozeSpan(
  source: string,
  startIndex: number,
  outerMathDelimiter: MathDelimiter,
  trackBraces: boolean,
): ParsedClozeSpan | null {
  const header = matchClozeHeader(source, startIndex);
  if (!header) {
    return null;
  }

  const len = source.length;
  const inMathJax = outerMathDelimiter !== null;
  let mathDelimiter: MathDelimiter = outerMathDelimiter;
  let sawInnerMath = false;
  let braceDepth = 0;

  const contentNodes: ClozeAstNode[] = [];
  let textStart = header.contentStart;
  let inHint = false;
  let hintStart = -1;
  let contentEnd = -1;
  let i = header.contentStart;

  const flushContentText = (end: number) => {
    if (end > textStart) {
      contentNodes.push({ type: "text", value: source.slice(textStart, end) });
    }
  };

  while (i < len) {
    // Inside content (not hint), check for nested cloze before scanning braces
    if (!inHint && source[i] === "{" && source[i + 1] === "{") {
      const nested = parseClozeSpan(source, i, mathDelimiter);
      if (nested) {
        flushContentText(i);
        contentNodes.push(nested.node);
        i = nested.nextIndex;
        textStart = i;
        continue;
      }
    }

    // Backslash escapes and MathJax delimiter transitions
    if (source[i] === "\\" && i + 1 < len) {
      const nextChar = source[i + 1];
      if (nextChar === "\\" || nextChar === "{" || nextChar === "}") {
        i += 2;
        continue;
      }
      if (mathDelimiter === null && nextChar === "(") {
        mathDelimiter = "\\)";
        sawInnerMath = true;
        i += 2;
        continue;
      }
      if (mathDelimiter === null && nextChar === "[") {
        mathDelimiter = "\\]";
        sawInnerMath = true;
        i += 2;
        continue;
      }
      if (mathDelimiter === null && nextChar === "b") {
        const env = matchLatexBeginEnvironment(source, i);
        if (env) {
          mathDelimiter = env.endToken;
          sawInnerMath = true;
          i += env.length;
          continue;
        }
      }
      if (
        (mathDelimiter === "\\)" && nextChar === ")") ||
        (mathDelimiter === "\\]" && nextChar === "]")
      ) {
        mathDelimiter = null;
        i += 2;
        continue;
      }
      if (mathDelimiter?.startsWith("\\end{") && source.startsWith(mathDelimiter, i)) {
        i += mathDelimiter.length;
        mathDelimiter = null;
        continue;
      }
    }

    // Balanced brace tracking (critical for LaTeX \frac{1}{\sqrt{2}} inside clozes)
    if (trackBraces && source[i] === "{") {
      braceDepth += 1;
      i += 1;
      continue;
    }

    if (source[i] === "}") {
      if (trackBraces && braceDepth > 0) {
        braceDepth -= 1;
        i += 1;
        continue;
      }
      if (source[i + 1] === "}") {
        // Closing `}}` at braceDepth 0
        if (!inHint) {
          flushContentText(i);
          contentEnd = i;
        }
        const rawContent = source.slice(header.contentStart, contentEnd);
        const rawHint = inHint ? source.slice(hintStart, i) : null;
        return {
          node: {
            type: "cloze",
            ordinals: header.ordinals,
            children: contentNodes,
            rawContent,
            hint: rawHint,
            inMathJax,
          },
          nextIndex: i + 2,
        };
      }
      i += 1;
      continue;
    }

    // Top-level hint separator `::`
    if (!inHint && braceDepth === 0 && source[i] === ":" && source[i + 1] === ":") {
      flushContentText(i);
      contentEnd = i;
      inHint = true;
      hintStart = i + 2;
      i += 2;
      continue;
    }

    i += 1;
  }

  // Fallback for unmatched literal `{` in non-math prose (e.g. `{{c1::if (x) { }}`)
  if (trackBraces && !inMathJax && !sawInnerMath) {
    return tryParseClozeSpan(source, startIndex, outerMathDelimiter, false);
  }

  return null;
}

function parseClozeSpan(
  source: string,
  startIndex: number,
  outerMathDelimiter: MathDelimiter,
): ParsedClozeSpan | null {
  return tryParseClozeSpan(source, startIndex, outerMathDelimiter, true);
}

/**
 * Parses a field string containing Cloze deletions (`{{c1::...}}`, hints, nested clozes,
 * multi-card ordinals `{{c1,2::...}}`, and Cloze-inside-MathJax braces) into an AST.
 */
export function parseClozeText(source: string): ClozeAstNode[] {
  const nodes: ClozeAstNode[] = [];
  const len = source.length;
  let mathDelimiter: MathDelimiter = null;
  let textStart = 0;
  let i = 0;

  const flushText = (end: number) => {
    if (end > textStart) {
      nodes.push({ type: "text", value: source.slice(textStart, end) });
    }
  };

  while (i < len) {
    if (source[i] === "\\" && i + 1 < len) {
      const nextChar = source[i + 1];
      if (nextChar === "\\" || nextChar === "{" || nextChar === "}") {
        i += 2;
        continue;
      }
      if (mathDelimiter === null && nextChar === "(") {
        mathDelimiter = "\\)";
        i += 2;
        continue;
      }
      if (mathDelimiter === null && nextChar === "[") {
        mathDelimiter = "\\]";
        i += 2;
        continue;
      }
      if (mathDelimiter === null && nextChar === "b") {
        const env = matchLatexBeginEnvironment(source, i);
        if (env) {
          mathDelimiter = env.endToken;
          i += env.length;
          continue;
        }
      }
      if (
        (mathDelimiter === "\\)" && nextChar === ")") ||
        (mathDelimiter === "\\]" && nextChar === "]")
      ) {
        mathDelimiter = null;
        i += 2;
        continue;
      }
      if (mathDelimiter?.startsWith("\\end{") && source.startsWith(mathDelimiter, i)) {
        i += mathDelimiter.length;
        mathDelimiter = null;
        continue;
      }
    }

    if (source[i] === "{" && source[i + 1] === "{") {
      const parsed = parseClozeSpan(source, i, mathDelimiter);
      if (parsed) {
        flushText(i);
        nodes.push(parsed.node);
        i = parsed.nextIndex;
        textStart = i;
        continue;
      }
    }

    i += 1;
  }

  flushText(len);
  return nodes;
}

function collectOrdinalsFromAst(nodes: readonly ClozeAstNode[], out: Set<number>): void {
  for (const node of nodes) {
    if (node.type === "text") {
      continue;
    }
    if (isFieldNonEmpty(node.rawContent)) {
      for (const ord of node.ordinals) {
        out.add(ord);
      }
    }
    collectOrdinalsFromAst(node.children, out);
  }
}

export function extractClozeOrdinals(source: string): number[] {
  const ast = parseClozeText(source);
  const ordinals = new Set<number>();
  collectOrdinalsFromAst(ast, ordinals);
  return [...ordinals].sort((a, b) => a - b);
}

function hasClozeFilter(filters: readonly string[]): boolean {
  return filters.some((filter) => {
    const low = filter.toLowerCase();
    return low === "cloze" || low === "cloze-only";
  });
}

function collectClozeFieldNamesFromTemplate(
  nodes: readonly TemplateNode[],
  fields: Readonly<Record<string, string>>,
  out: Set<string>,
): void {
  for (const node of nodes) {
    if (node.type === "field") {
      if (hasClozeFilter(node.filters)) {
        out.add(node.fieldName);
      }
      continue;
    }

    if (node.type === "section") {
      // Ordinal conditionals ({{#c1}}, {{^c1}}) depend on the active ordinal itself,
      // so recurse through them unconditionally during ordinal discovery.
      if (parseClozeOrdinalFieldName(node.fieldName) !== null) {
        collectClozeFieldNamesFromTemplate(node.children, fields, out);
        continue;
      }

      const nonEmpty = isFieldNonEmpty(lookupNoteField(fields, node.fieldName).value);
      if ((node.kind === "positive" && nonEmpty) || (node.kind === "negative" && !nonEmpty)) {
        collectClozeFieldNamesFromTemplate(node.children, fields, out);
      }
    }
  }
}

/**
 * Deterministically emits one active CardSpec per distinct positive cloze ordinal
 * referenced by cloze-filtered fields on the Cloze Note Type's primary front template.
 */
export function listClozeCards(
  noteType: NoteType,
  note: Pick<Note, "fields">,
): readonly CardSpec[] {
  if (noteType.kind !== "cloze") {
    throw new Error(`listClozeCards requires a "cloze" Note Type; received "${noteType.kind}".`);
  }

  const primaryTemplate = getPrimaryClozeTemplate(noteType);
  if (!primaryTemplate) {
    return [];
  }

  const ast = parseTemplate(primaryTemplate.frontTemplate);
  const clozeFieldNames = new Set<string>();
  collectClozeFieldNamesFromTemplate(ast, note.fields, clozeFieldNames);

  if (clozeFieldNames.size === 0) {
    return [];
  }

  const ordinals = new Set<number>();
  for (const fieldName of clozeFieldNames) {
    const lookup = lookupNoteField(note.fields, fieldName);
    if (!lookup.found || !lookup.value) {
      continue;
    }
    for (const ordinal of extractClozeOrdinals(lookup.value)) {
      ordinals.add(ordinal);
    }
  }

  const sortedOrdinals = [...ordinals].sort((a, b) => a - b);
  return sortedOrdinals.map((ordinal) => ({
    generationKey: formatClozeGenerationKey(ordinal),
    templateId: primaryTemplate.id,
    templateName: formatClozeCardDisplayName(primaryTemplate.name, ordinal),
    ordinal,
    deckOverrideId: primaryTemplate.deckOverrideId,
  }));
}

function renderTextSegment(text: string, isHtml: boolean): string {
  return isHtml ? text : escapeHtmlText(text);
}

function renderUnwrappedChildren(nodes: readonly ClozeAstNode[], isHtml: boolean): string {
  const parts: string[] = [];
  for (const node of nodes) {
    if (node.type === "text") {
      parts.push(renderTextSegment(node.value, isHtml));
    } else {
      parts.push(renderUnwrappedChildren(node.children, isHtml));
    }
  }
  return parts.join("");
}

function formatClozePlaceholder(hint: string | null, isHtml: boolean): string {
  if (hint !== null) {
    const check = isHtml ? stripHtmlToPlainText(hint).trim() : hint.trim();
    if (check.length > 0 || (isHtml && /<(img|audio|video|svg|ruby)\b/i.test(hint))) {
      const renderedHint = isHtml ? hint : escapeHtmlText(hint);
      return `[${renderedHint}]`;
    }
  }
  return "[...]";
}

function renderClozeNodes(
  nodes: readonly ClozeAstNode[],
  activeOrdinal: number,
  side: "front" | "back",
  isHtml: boolean,
): string {
  const parts: string[] = [];

  for (const node of nodes) {
    if (node.type === "text") {
      parts.push(renderTextSegment(node.value, isHtml));
      continue;
    }

    const isActive = node.ordinals.includes(activeOrdinal);
    if (!isActive) {
      parts.push(renderClozeNodes(node.children, activeOrdinal, side, isHtml));
      continue;
    }

    if (side === "front") {
      const placeholder = formatClozePlaceholder(node.hint, isHtml);
      if (node.inMathJax) {
        parts.push(placeholder);
      } else {
        parts.push(`<span class="cloze" data-ordinal="${activeOrdinal}">${placeholder}</span>`);
      }
    } else {
      const revealed = renderUnwrappedChildren(node.children, isHtml);
      if (node.inMathJax) {
        parts.push(revealed);
      } else {
        parts.push(`<span class="cloze" data-ordinal="${activeOrdinal}">${revealed}</span>`);
      }
    }
  }

  return parts.join("");
}

/**
 * Renders a field with the `cloze:` filter for a specific active ordinal and card side.
 * On Front, active cloze answers are strictly omitted and replaced with `[...]` or `[hint]`.
 */
export function renderClozeField(
  value: string,
  isHtml: boolean,
  activeOrdinal: number,
  side: "front" | "back",
): string {
  const ast = parseClozeText(value);
  return renderClozeNodes(ast, activeOrdinal, side, isHtml);
}

function collectActiveClozeFragments(
  nodes: readonly ClozeAstNode[],
  activeOrdinal: number,
  side: "front" | "back",
  isHtml: boolean,
  out: string[],
): void {
  for (const node of nodes) {
    if (node.type === "text") {
      continue;
    }
    if (node.ordinals.includes(activeOrdinal)) {
      if (side === "front") {
        const placeholder = formatClozePlaceholder(node.hint, isHtml);
        out.push(
          node.inMathJax
            ? placeholder
            : `<span class="cloze" data-ordinal="${activeOrdinal}">${placeholder}</span>`,
        );
      } else {
        out.push(renderUnwrappedChildren(node.children, isHtml));
      }
    } else {
      collectActiveClozeFragments(node.children, activeOrdinal, side, isHtml, out);
    }
  }
}

/**
 * Renders a field with the `cloze-only:` filter for a specific active ordinal and card side.
 * On Back, outputs only the active cloze deletion(s) joined with ", ".
 * On Front, outputs only placeholder(s) so answers never leak prior to reveal.
 */
export function renderClozeOnlyField(
  value: string,
  isHtml: boolean,
  activeOrdinal: number,
  side: "front" | "back",
): string {
  const ast = parseClozeText(value);
  const fragments: string[] = [];
  collectActiveClozeFragments(ast, activeOrdinal, side, isHtml, fragments);
  return fragments.join(", ");
}

/**
 * Extracts raw active cloze answer HTML/text fragments for `type:cloze:` grading (host-only).
 */
export function extractActiveClozeAnswerValue(
  value: string,
  isHtml: boolean,
  activeOrdinal: number,
): string {
  const ast = parseClozeText(value);
  const fragments: string[] = [];
  collectActiveClozeFragments(ast, activeOrdinal, "back", isHtml, fragments);
  return fragments.join(", ");
}
