import type { CardTemplate, NoteFieldDefinition, NoteTypeKind } from "@openstudy/domain";
import { parseClozeOrdinalFieldName } from "./cloze";
import { doesStandardFrontGenerateCard, SPECIAL_FIELD_NAMES } from "./mustache";

export type TemplateDiagnosticSeverity = "warning" | "error";

export type TemplateDiagnosticCode =
  | "unknown_field"
  | "unclosed_section"
  | "unmatched_closing_section"
  | "mismatched_closing_section"
  | "unclosed_tag"
  | "empty_front"
  | "front_side_on_front"
  | "missing_cloze_filter";

export interface TemplateDiagnostic {
  readonly code: TemplateDiagnosticCode;
  readonly severity: TemplateDiagnosticSeverity;
  readonly side: "front" | "back";
  readonly templateId?: string;
  readonly templateName?: string;
  readonly fieldName?: string;
  readonly message: string;
}

export interface DiagnoseCardTemplateInput {
  readonly noteTypeKind: NoteTypeKind;
  readonly fields: readonly Pick<NoteFieldDefinition, "name" | "kind">[];
  readonly template: Pick<CardTemplate, "id" | "name" | "frontTemplate" | "backTemplate">;
  readonly sampleFields?: Readonly<Record<string, string>>;
}

function splitTagExpressionOutsideQuotes(rawInner: string): string[] {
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

function parseTagExpression(rawInner: string): { filters: string[]; fieldName: string } {
  const parts = splitTagExpressionOutsideQuotes(rawInner);
  const fieldName = parts.pop() ?? "";
  const filters = parts.filter((part) => part.length > 0);
  return { filters, fieldName };
}

function isSpecialField(name: string): boolean {
  return SPECIAL_FIELD_NAMES.has(name);
}

function scanTemplateSide(options: {
  readonly templateSource: string;
  readonly side: "front" | "back";
  readonly noteTypeKind: NoteTypeKind;
  readonly knownFieldNamesLower: ReadonlySet<string>;
  readonly templateId: string;
  readonly templateName: string;
  readonly diagnostics: TemplateDiagnostic[];
}): { readonly hasClozeFilterOnKnownField: boolean } {
  const {
    templateSource,
    side,
    noteTypeKind,
    knownFieldNamesLower,
    templateId,
    templateName,
    diagnostics,
  } = options;
  const sideLabel = side === "front" ? "Front" : "Back";
  const openStack: Array<{ readonly prefix: "#" | "^"; readonly fieldName: string }> = [];
  const reportedUnknownFields = new Set<string>();
  let hasClozeFilterOnKnownField = false;

  const checkFieldReference = (rawFieldName: string, isSection: boolean) => {
    const fieldName = rawFieldName.trim();
    if (!fieldName) {
      return;
    }
    if (fieldName === "FrontSide") {
      if (side === "front") {
        diagnostics.push({
          code: "front_side_on_front",
          severity: "warning",
          side,
          templateId,
          templateName,
          fieldName,
          message: `"{{FrontSide}}" is only populated on the Back template.`,
        });
      }
      return;
    }
    if (isSpecialField(fieldName)) {
      return;
    }
    if (isSection && noteTypeKind === "cloze" && parseClozeOrdinalFieldName(fieldName) !== null) {
      return;
    }
    const lower = fieldName.toLowerCase();
    if (!knownFieldNamesLower.has(lower)) {
      if (!reportedUnknownFields.has(lower)) {
        reportedUnknownFields.add(lower);
        diagnostics.push({
          code: "unknown_field",
          severity: "warning",
          side,
          templateId,
          templateName,
          fieldName,
          message: `Unknown field "{{${fieldName}}}" referenced on ${sideLabel} template.`,
        });
      }
    }
  };

  let cursor = 0;
  const len = templateSource.length;

  while (cursor < len) {
    const open = templateSource.indexOf("{{", cursor);
    if (open === -1) {
      break;
    }
    const close = templateSource.indexOf("}}", open + 2);
    if (close === -1) {
      diagnostics.push({
        code: "unclosed_tag",
        severity: "error",
        side,
        templateId,
        templateName,
        message: `Unclosed Mustache tag starting with "${templateSource.slice(open, open + 24)}" on ${sideLabel} template.`,
      });
      break;
    }

    const rawTag = templateSource.slice(open + 2, close).trim();
    cursor = close + 2;

    if (!rawTag || rawTag.startsWith("!")) {
      continue;
    }

    if (rawTag.startsWith("#") || rawTag.startsWith("^")) {
      const prefix = rawTag[0] as "#" | "^";
      const fieldName = rawTag.slice(1).trim();
      openStack.push({ prefix, fieldName });
      checkFieldReference(fieldName, true);
      continue;
    }

    if (rawTag.startsWith("/")) {
      const closeName = rawTag.slice(1).trim();
      if (openStack.length === 0) {
        diagnostics.push({
          code: "unmatched_closing_section",
          severity: "error",
          side,
          templateId,
          templateName,
          fieldName: closeName,
          message: `Unexpected closing section "{{/${closeName}}}" with no matching opening section on ${sideLabel} template.`,
        });
        continue;
      }

      const top = openStack[openStack.length - 1];
      if (top && top.fieldName.toLowerCase() === closeName.toLowerCase()) {
        openStack.pop();
        continue;
      }

      // Check if it closes an outer section, leaving inner sections unclosed
      let matchIdx = -1;
      for (let i = openStack.length - 1; i >= 0; i -= 1) {
        const entry = openStack[i];
        if (entry && entry.fieldName.toLowerCase() === closeName.toLowerCase()) {
          matchIdx = i;
          break;
        }
      }

      if (matchIdx !== -1) {
        while (openStack.length > matchIdx + 1) {
          const unclosed = openStack.pop();
          if (unclosed) {
            diagnostics.push({
              code: "unclosed_section",
              severity: "error",
              side,
              templateId,
              templateName,
              fieldName: unclosed.fieldName,
              message: `Unclosed section "{{${unclosed.prefix}${unclosed.fieldName}}}" before "{{/${closeName}}}" on ${sideLabel} template.`,
            });
          }
        }
        openStack.pop();
      } else {
        diagnostics.push({
          code: "mismatched_closing_section",
          severity: "error",
          side,
          templateId,
          templateName,
          fieldName: closeName,
          message: `Closing section "{{/${closeName}}}" does not match open section "{{${top?.prefix ?? "#"}${top?.fieldName ?? ""}}}" on ${sideLabel} template.`,
        });
      }
      continue;
    }

    const { filters, fieldName } = parseTagExpression(rawTag);
    checkFieldReference(fieldName, false);

    if (
      side === "front" &&
      noteTypeKind === "cloze" &&
      knownFieldNamesLower.has(fieldName.toLowerCase()) &&
      filters.some((f) => {
        const lowered = f.toLowerCase();
        return lowered === "cloze" || lowered === "cloze-only";
      })
    ) {
      hasClozeFilterOnKnownField = true;
    }
  }

  for (let i = openStack.length - 1; i >= 0; i -= 1) {
    const unclosed = openStack[i];
    if (!unclosed) continue;
    diagnostics.push({
      code: "unclosed_section",
      severity: "error",
      side,
      templateId,
      templateName,
      fieldName: unclosed.fieldName,
      message: `Unclosed section "{{${unclosed.prefix}${unclosed.fieldName}}}" is missing "{{/${unclosed.fieldName}}}" on ${sideLabel} template.`,
    });
  }

  return { hasClozeFilterOnKnownField };
}

/**
 * Analyzes a Card Template's Front and Back Mustache syntax against the Note Type's
 * defined fields and optional preview Note values, returning structured diagnostics for
 * unknown fields, unmatched/unclosed sections, and empty-front warnings.
 */
export function diagnoseCardTemplate(
  input: DiagnoseCardTemplateInput,
): readonly TemplateDiagnostic[] {
  const diagnostics: TemplateDiagnostic[] = [];
  const { noteTypeKind, fields, template, sampleFields } = input;
  const definedFieldNames = fields.map((f) => f.name);
  const knownFieldNamesLower = new Set(definedFieldNames.map((name) => name.toLowerCase()));

  const frontScan = scanTemplateSide({
    templateSource: template.frontTemplate,
    side: "front",
    noteTypeKind,
    knownFieldNamesLower,
    templateId: template.id,
    templateName: template.name,
    diagnostics,
  });

  scanTemplateSide({
    templateSource: template.backTemplate,
    side: "back",
    noteTypeKind,
    knownFieldNamesLower,
    templateId: template.id,
    templateName: template.name,
    diagnostics,
  });

  // Empty-front checks
  if (template.frontTemplate.trim().length === 0) {
    diagnostics.push({
      code: "empty_front",
      severity: "warning",
      side: "front",
      templateId: template.id,
      templateName: template.name,
      message: "Front template is empty and will never generate Cards.",
    });
  } else if (noteTypeKind === "standard") {
    const syntheticFields: Record<string, string> = {};
    for (const field of fields) {
      syntheticFields[field.name] = "Sample";
    }
    const canEverGenerate = doesStandardFrontGenerateCard(
      template.frontTemplate,
      syntheticFields,
      definedFieldNames,
    );
    if (!canEverGenerate) {
      diagnostics.push({
        code: "empty_front",
        severity: "warning",
        side: "front",
        templateId: template.id,
        templateName: template.name,
        message:
          "Front template does not positively reference any Note field and will never generate Cards.",
      });
    } else if (
      sampleFields &&
      !doesStandardFrontGenerateCard(template.frontTemplate, sampleFields, definedFieldNames)
    ) {
      diagnostics.push({
        code: "empty_front",
        severity: "warning",
        side: "front",
        templateId: template.id,
        templateName: template.name,
        message: "Front template renders empty for the currently selected preview Note.",
      });
    }
  } else if (noteTypeKind === "cloze" && !frontScan.hasClozeFilterOnKnownField) {
    diagnostics.push({
      code: "missing_cloze_filter",
      severity: "warning",
      side: "front",
      templateId: template.id,
      templateName: template.name,
      message: "Cloze Front template does not contain a {{cloze:Field}} placeholder.",
    });
  }

  return diagnostics;
}
