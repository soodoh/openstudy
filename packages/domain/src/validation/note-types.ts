import type { CardTemplateInput } from "../commands";
import type {
  BuiltInNoteTypeKind,
  NoteFieldDefinition,
  NoteFieldKind,
  NoteTypeKind,
} from "../models";
import {
  type CommandValidatorMap,
  isNonNegativeInt,
  isValidEntityId,
  pushPrefixedIssues,
  type ValidationIssue,
  type ValidationResult,
} from "./primitives";

const VALID_NOTE_TYPE_KINDS = new Set<NoteTypeKind>([
  "standard",
  "cloze",
  "image_occlusion",
  "programmable",
]);
const VALID_BUILTIN_KINDS = new Set<BuiltInNoteTypeKind>([
  "basic",
  "basic_reversed",
  "basic_optional_reversed",
  "basic_type_in",
  "cloze",
  "image_occlusion",
]);
const VALID_FIELD_KINDS = new Set<NoteFieldKind>([
  "rich_text",
  "plain_text",
  "cloze_text",
  "image_occlusion",
]);

export interface NoteTypeValidationInput {
  readonly name: string;
  readonly kind: NoteTypeKind;
  readonly builtInKind?: BuiltInNoteTypeKind | null;
  readonly css: string;
  readonly fields: readonly NoteFieldDefinition[];
  readonly cardTemplates: readonly CardTemplateInput[];
}

function validateNoteTypeFields(
  fields: readonly NoteFieldDefinition[],
  issues: ValidationIssue[],
): void {
  if (!Array.isArray(fields) || fields.length === 0) {
    issues.push({ path: "fields", message: "Note Type must define at least one field." });
    return;
  }

  const fieldIds = new Set<string>();
  const fieldNames = new Set<string>();
  for (let i = 0; i < fields.length; i += 1) {
    const field = fields[i];
    if (!field) continue;
    if (!isValidEntityId(field.id)) {
      issues.push({ path: `fields[${i}].id`, message: "Invalid field ID." });
    } else if (fieldIds.has(field.id)) {
      issues.push({ path: `fields[${i}].id`, message: "Duplicate field ID." });
    } else {
      fieldIds.add(field.id);
    }

    const trimmedName = typeof field.name === "string" ? field.name.trim() : "";
    if (!trimmedName || trimmedName.length > 120) {
      issues.push({ path: `fields[${i}].name`, message: "Invalid field name." });
    } else {
      const lower = trimmedName.toLowerCase();
      if (fieldNames.has(lower)) {
        issues.push({ path: `fields[${i}].name`, message: "Duplicate field name." });
      } else {
        fieldNames.add(lower);
      }
    }

    if (!VALID_FIELD_KINDS.has(field.kind)) {
      issues.push({ path: `fields[${i}].kind`, message: "Invalid field kind." });
    }
    if (!isNonNegativeInt(field.ordinal)) {
      issues.push({ path: `fields[${i}].ordinal`, message: "Must be a non-negative integer." });
    }
    if (typeof field.sticky !== "boolean") {
      issues.push({ path: `fields[${i}].sticky`, message: "Must be a boolean." });
    }
    if (typeof field.rtl !== "boolean") {
      issues.push({ path: `fields[${i}].rtl`, message: "Must be a boolean." });
    }
  }
}

function validateCardTemplates(
  cardTemplates: readonly CardTemplateInput[],
  issues: ValidationIssue[],
): void {
  if (!Array.isArray(cardTemplates) || cardTemplates.length === 0) {
    issues.push({
      path: "cardTemplates",
      message: "Note Type must define at least one Card Template.",
    });
    return;
  }

  const templateIds = new Set<string>();
  const ordinals = new Set<number>();
  for (let i = 0; i < cardTemplates.length; i += 1) {
    const tpl = cardTemplates[i];
    if (!tpl) continue;
    if (!isValidEntityId(tpl.id)) {
      issues.push({ path: `cardTemplates[${i}].id`, message: "Invalid Card Template ID." });
    } else if (templateIds.has(tpl.id)) {
      issues.push({ path: `cardTemplates[${i}].id`, message: "Duplicate Card Template ID." });
    } else {
      templateIds.add(tpl.id);
    }

    if (typeof tpl.name !== "string" || tpl.name.trim().length === 0) {
      issues.push({ path: `cardTemplates[${i}].name`, message: "Invalid Card Template name." });
    }
    if (!isNonNegativeInt(tpl.ordinal)) {
      issues.push({
        path: `cardTemplates[${i}].ordinal`,
        message: "Must be a non-negative integer.",
      });
    } else if (ordinals.has(tpl.ordinal)) {
      issues.push({
        path: `cardTemplates[${i}].ordinal`,
        message: "Duplicate Card Template ordinal.",
      });
    } else {
      ordinals.add(tpl.ordinal);
    }

    if (typeof tpl.frontTemplate !== "string") {
      issues.push({ path: `cardTemplates[${i}].frontTemplate`, message: "Must be a string." });
    }
    if (typeof tpl.backTemplate !== "string") {
      issues.push({ path: `cardTemplates[${i}].backTemplate`, message: "Must be a string." });
    }
    if (tpl.deckOverrideId !== null && !isValidEntityId(tpl.deckOverrideId)) {
      issues.push({
        path: `cardTemplates[${i}].deckOverrideId`,
        message: "Must be null or a valid Deck ID.",
      });
    }
  }
}

export function validateNoteTypeInput(
  input: NoteTypeValidationInput,
): ValidationResult<NoteTypeValidationInput> {
  const issues: ValidationIssue[] = [];

  if (
    typeof input.name !== "string" ||
    input.name.trim().length === 0 ||
    input.name.trim().length > 120
  ) {
    issues.push({ path: "name", message: "Must be a non-empty string up to 120 characters." });
  }
  if (!VALID_NOTE_TYPE_KINDS.has(input.kind)) {
    issues.push({ path: "kind", message: "Invalid Note Type kind." });
  }
  if (
    input.builtInKind !== undefined &&
    input.builtInKind !== null &&
    !VALID_BUILTIN_KINDS.has(input.builtInKind)
  ) {
    issues.push({ path: "builtInKind", message: "Invalid builtInKind." });
  }
  if (typeof input.css !== "string") {
    issues.push({ path: "css", message: "Must be a string." });
  }

  validateNoteTypeFields(input.fields, issues);
  validateCardTemplates(input.cardTemplates, issues);

  return issues.length === 0 ? { ok: true, value: input } : { ok: false, issues };
}

export const noteTypeCommandValidators: CommandValidatorMap<
  "note_type.create" | "note_type.update" | "note_type.delete"
> = {
  "note_type.create"(payload, issues) {
    if (!isValidEntityId(payload.id)) {
      issues.push({ path: "command.payload.id", message: "Invalid Note Type ID." });
    }
    const check = validateNoteTypeInput(payload);
    if (!check.ok) {
      pushPrefixedIssues(issues, "command.payload", check.issues);
    }
  },

  "note_type.update"(payload, issues) {
    if (!isValidEntityId(payload.id)) {
      issues.push({ path: "command.payload.id", message: "Invalid Note Type ID." });
    }
    if (
      payload.name !== undefined &&
      (typeof payload.name !== "string" ||
        payload.name.trim().length === 0 ||
        payload.name.trim().length > 120)
    ) {
      issues.push({
        path: "command.payload.name",
        message: "Must be a non-empty string up to 120 characters.",
      });
    }
    if (payload.css !== undefined && typeof payload.css !== "string") {
      issues.push({ path: "command.payload.css", message: "Must be a string." });
    }
    if (payload.fields !== undefined) {
      const fieldIssues: ValidationIssue[] = [];
      validateNoteTypeFields(payload.fields, fieldIssues);
      pushPrefixedIssues(issues, "command.payload", fieldIssues);
    }
    if (payload.cardTemplates !== undefined) {
      const tplIssues: ValidationIssue[] = [];
      validateCardTemplates(payload.cardTemplates, tplIssues);
      pushPrefixedIssues(issues, "command.payload", tplIssues);
    }
    if (
      payload.confirmOrphanCards !== undefined &&
      typeof payload.confirmOrphanCards !== "boolean"
    ) {
      issues.push({
        path: "command.payload.confirmOrphanCards",
        message: "Must be a boolean.",
      });
    }
  },

  "note_type.delete"(payload, issues) {
    if (!isValidEntityId(payload.id)) {
      issues.push({ path: "command.payload.id", message: "Invalid Note Type ID." });
    }
  },
};
