import { stripHtmlToPlainText } from "./html-utils";

export type TemplateNode =
  | { readonly type: "text"; readonly value: string }
  | { readonly type: "field"; readonly filters: readonly string[]; readonly fieldName: string }
  | {
      readonly type: "section";
      readonly kind: "positive" | "negative";
      readonly fieldName: string;
      readonly children: readonly TemplateNode[];
    };

export const SPECIAL_FIELD_NAMES = new Set([
  "Deck",
  "Subdeck",
  "Tags",
  "Type",
  "Card",
  "CardFlag",
  "FrontSide",
]);

const MEDIA_PRESENCE_PATTERN = /<(img|audio|video|svg|hr)\b|\[sound:[^\]]+\]/i;

/**
 * Anki-compatible field non-emptiness check:
 * true if the field contains media/sound markers OR non-whitespace text after stripping HTML tags.
 */
export function isFieldNonEmpty(rawValue: string | undefined): boolean {
  if (!rawValue) {
    return false;
  }
  if (MEDIA_PRESENCE_PATTERN.test(rawValue)) {
    return true;
  }
  return stripHtmlToPlainText(rawValue).trim().length > 0;
}

/**
 * Resolves a field value from the Note's field map (exact match first, case-insensitive fallback).
 */
export function lookupNoteField(
  fields: Readonly<Record<string, string>>,
  fieldName: string,
): { found: boolean; canonicalName: string; value: string } {
  if (Object.hasOwn(fields, fieldName)) {
    return { found: true, canonicalName: fieldName, value: fields[fieldName] ?? "" };
  }
  const lowered = fieldName.toLowerCase();
  for (const [key, value] of Object.entries(fields)) {
    if (key.toLowerCase() === lowered) {
      return { found: true, canonicalName: key, value: value ?? "" };
    }
  }
  return { found: false, canonicalName: fieldName, value: "" };
}

export function splitTagExpressionOutsideQuotes(rawInner: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: string | null = null;

  for (let i = 0; i < rawInner.length; i += 1) {
    const ch = rawInner[i] ?? "";
    if (quote) {
      current += ch;
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ":") {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }

  parts.push(current.trim());
  return parts;
}

export function parseTagExpression(rawInner: string): { filters: string[]; fieldName: string } {
  const parts = splitTagExpressionOutsideQuotes(rawInner);
  const fieldName = parts.pop() ?? "";
  const filters = parts.filter((part) => part.length > 0);
  return { filters, fieldName };
}

/**
 * Parses a Mustache card template into an AST with proper nested section handling.
 */
export function parseTemplate(template: string): TemplateNode[] {
  const root: TemplateNode[] = [];
  const stack: Array<{
    kind: "positive" | "negative";
    fieldName: string;
    children: TemplateNode[];
  }> = [];

  const currentChildren = (): TemplateNode[] => {
    const top = stack[stack.length - 1];
    return top ? top.children : root;
  };

  let cursor = 0;
  const len = template.length;

  while (cursor < len) {
    const open = template.indexOf("{{", cursor);
    if (open === -1) {
      if (cursor < len) {
        currentChildren().push({ type: "text", value: template.slice(cursor) });
      }
      break;
    }

    if (open > cursor) {
      currentChildren().push({ type: "text", value: template.slice(cursor, open) });
    }

    const close = template.indexOf("}}", open + 2);
    if (close === -1) {
      currentChildren().push({ type: "text", value: template.slice(open) });
      break;
    }

    const rawTag = template.slice(open + 2, close).trim();
    cursor = close + 2;

    if (!rawTag) {
      continue;
    }

    if (rawTag.startsWith("#")) {
      const fieldName = rawTag.slice(1).trim();
      stack.push({ kind: "positive", fieldName, children: [] });
      continue;
    }

    if (rawTag.startsWith("^")) {
      const fieldName = rawTag.slice(1).trim();
      stack.push({ kind: "negative", fieldName, children: [] });
      continue;
    }

    if (rawTag.startsWith("/")) {
      const closeName = rawTag.slice(1).trim();
      // Find matching open section on stack
      let matchIdx = -1;
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        const entry = stack[i];
        if (entry && entry.fieldName.toLowerCase() === closeName.toLowerCase()) {
          matchIdx = i;
          break;
        }
      }
      if (matchIdx !== -1) {
        while (stack.length > matchIdx) {
          const popped = stack.pop();
          if (popped) {
            currentChildren().push({
              type: "section",
              kind: popped.kind,
              fieldName: popped.fieldName,
              children: popped.children,
            });
          }
        }
      }
      continue;
    }

    // Comment tag {{! ... }}
    if (rawTag.startsWith("!")) {
      continue;
    }

    const { filters, fieldName } = parseTagExpression(rawTag);
    if (fieldName) {
      currentChildren().push({ type: "field", filters, fieldName });
    }
  }

  // Close any unclosed sections gracefully
  while (stack.length > 0) {
    const popped = stack.pop();
    if (popped) {
      currentChildren().push({
        type: "section",
        kind: popped.kind,
        fieldName: popped.fieldName,
        children: popped.children,
      });
    }
  }

  return root;
}

interface EmptinessEvalResult {
  hasPositiveNoteField: boolean;
  hasVisibleOutput: boolean;
}

function evalEmptinessNodes(
  nodes: readonly TemplateNode[],
  fields: Readonly<Record<string, string>>,
  noteFieldNames: ReadonlySet<string>,
): EmptinessEvalResult {
  let hasPositiveNoteField = false;
  let hasVisibleOutput = false;

  const isKnownNoteField = (name: string): boolean => {
    if (SPECIAL_FIELD_NAMES.has(name)) {
      return false;
    }
    return noteFieldNames.has(name.toLowerCase()) || lookupNoteField(fields, name).found;
  };

  for (const node of nodes) {
    if (node.type === "text") {
      if (isFieldNonEmpty(node.value)) {
        hasVisibleOutput = true;
      }
      continue;
    }

    if (node.type === "field") {
      if (!isKnownNoteField(node.fieldName)) {
        continue;
      }
      const { value } = lookupNoteField(fields, node.fieldName);
      if (isFieldNonEmpty(value)) {
        hasPositiveNoteField = true;
        hasVisibleOutput = true;
      }
      continue;
    }

    // Section node (#Field or ^Field)
    const isNoteField = isKnownNoteField(node.fieldName);
    const nonEmpty = isNoteField
      ? isFieldNonEmpty(lookupNoteField(fields, node.fieldName).value)
      : false;

    if (node.kind === "positive") {
      if (nonEmpty) {
        const childResult = evalEmptinessNodes(node.children, fields, noteFieldNames);
        if (childResult.hasVisibleOutput) {
          hasVisibleOutput = true;
          hasPositiveNoteField = true;
        }
        if (childResult.hasPositiveNoteField) {
          hasPositiveNoteField = true;
        }
      }
    } else {
      // Negative section (^Field): only enters when field is empty, and NEVER itself counts
      // as a positive Note field reference unless an inner positive Note field contributes.
      if (!nonEmpty) {
        const childResult = evalEmptinessNodes(node.children, fields, noteFieldNames);
        if (childResult.hasPositiveNoteField) {
          hasPositiveNoteField = true;
        }
        if (childResult.hasVisibleOutput) {
          hasVisibleOutput = true;
        }
      }
    }
  }

  return { hasPositiveNoteField, hasVisibleOutput };
}

/**
 * Determines whether a Standard Card Template's front generates an active Card for a Note
 * following Anki-compatible front-emptiness rules:
 * - Must actively reference at least one non-empty Note field (with non-empty rendered contribution).
 * - Static-only, special-field-only, and negation-only (`{{^Field}}`) fronts never generate blank cards.
 */
export function doesStandardFrontGenerateCard(
  frontTemplate: string,
  fields: Readonly<Record<string, string>>,
  definedFieldNames: readonly string[],
): boolean {
  const ast = parseTemplate(frontTemplate);
  const noteFieldNames = new Set(definedFieldNames.map((name) => name.toLowerCase()));
  const result = evalEmptinessNodes(ast, fields, noteFieldNames);
  return result.hasPositiveNoteField && result.hasVisibleOutput;
}
