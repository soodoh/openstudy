import {
  isValidNoteFieldEditPayload,
  isValidOfflineNoteAuthoring,
  isValidOfflineNoteChangePayload,
  MAX_OFFLINE_NOTE_FIELD_LENGTH,
} from "../collection-sync";
import { compileFindReplacePattern } from "../find-replace";
import { normalizeTag } from "../hierarchy";
import {
  type CommandValidatorMap,
  isNoteFieldValues,
  isValidEntityId,
  pushPrefixedIssues,
  type ValidationIssue,
} from "./primitives";
import { validateSchedulingState } from "./study";

function validateTagListAtPath(tags: unknown, path: string, issues: ValidationIssue[]): void {
  if (!Array.isArray(tags)) {
    issues.push({ path, message: "Tags must be an array." });
    return;
  }
  for (let i = 0; i < tags.length; i += 1) {
    const tag = tags[i];
    if (tag !== undefined && normalizeTag(tag) === null) {
      issues.push({
        path: `${path}[${i}]`,
        message: "Invalid tag (must be non-empty without internal whitespace).",
      });
    }
  }
}

function validateTagList(tags: unknown, issues: ValidationIssue[]): void {
  validateTagListAtPath(tags, "command.payload.tags", issues);
}

function validateUniqueNoteIds(noteIds: unknown, path: string, issues: ValidationIssue[]): void {
  if (!Array.isArray(noteIds) || noteIds.length === 0) {
    issues.push({ path, message: "At least one Note ID is required." });
    return;
  }
  const seen = new Set<string>();
  for (let i = 0; i < noteIds.length; i += 1) {
    const id = noteIds[i];
    if (!isValidEntityId(id)) {
      issues.push({ path: `${path}[${i}]`, message: "Invalid Note ID." });
    } else if (seen.has(id)) {
      issues.push({ path: `${path}[${i}]`, message: `Duplicate Note ID "${id}".` });
    } else {
      seen.add(id);
    }
  }
}

function validateNoteIdOnly(payload: { readonly id: string }, issues: ValidationIssue[]): void {
  if (!isValidEntityId(payload.id)) {
    issues.push({ path: "command.payload.id", message: "Invalid Note ID." });
  }
}

export const noteCommandValidators: CommandValidatorMap<
  | "note.create"
  | "note.update"
  | "note.edit_field"
  | "note.offline_change"
  | "note.offline_author"
  | "note.trash"
  | "note.restore"
  | "note.bulk_update_tags"
  | "note.bulk_trash"
  | "note.bulk_change_note_type"
  | "note.bulk_find_replace"
> = {
  "note.create"(payload, issues) {
    if (!isValidEntityId(payload.id)) {
      issues.push({ path: "command.payload.id", message: "Invalid Note ID." });
    }
    if (!isValidEntityId(payload.noteTypeId)) {
      issues.push({ path: "command.payload.noteTypeId", message: "Invalid noteTypeId." });
    }
    if (!isNoteFieldValues(payload.fields)) {
      issues.push({
        path: "command.payload.fields",
        message: "Fields map with string values is required.",
      });
    }
    validateTagList(payload.tags, issues);
    if (!Array.isArray(payload.cards) || payload.cards.length === 0) {
      issues.push({
        path: "command.payload.cards",
        message: "Note must generate at least one Card.",
      });
      return;
    }
    for (let i = 0; i < payload.cards.length; i += 1) {
      const card = payload.cards[i];
      if (!card) continue;
      if (!isValidEntityId(card.id)) {
        issues.push({ path: `command.payload.cards[${i}].id`, message: "Invalid Card ID." });
      }
      if (!isValidEntityId(card.deckId)) {
        issues.push({
          path: `command.payload.cards[${i}].deckId`,
          message: "Invalid Home Deck ID.",
        });
      }
      if (typeof card.generationKey !== "string" || card.generationKey.trim().length === 0) {
        issues.push({
          path: `command.payload.cards[${i}].generationKey`,
          message: "Invalid generationKey.",
        });
      }
      if (card.scheduling !== undefined) {
        const schedCheck = validateSchedulingState(card.scheduling);
        if (!schedCheck.ok) {
          pushPrefixedIssues(issues, `command.payload.cards[${i}].scheduling`, schedCheck.issues);
        }
      }
    }
  },

  "note.update"(payload, issues) {
    if (payload.fields !== undefined && !isNoteFieldValues(payload.fields)) {
      issues.push({
        path: "command.payload.fields",
        message: "Fields map must have string values.",
      });
    }
    if (!isValidEntityId(payload.id)) {
      issues.push({ path: "command.payload.id", message: "Invalid Note ID." });
    }
    if (payload.tags !== undefined) {
      validateTagList(payload.tags, issues);
    }
    if (payload.defaultDeckId !== undefined && !isValidEntityId(payload.defaultDeckId)) {
      issues.push({ path: "command.payload.defaultDeckId", message: "Invalid defaultDeckId." });
    }
    if (
      payload.confirmOrphanCards !== undefined &&
      typeof payload.confirmOrphanCards !== "boolean"
    ) {
      issues.push({
        path: "command.payload.confirmOrphanCards",
        message: "confirmOrphanCards must be a boolean.",
      });
    }
    if (payload.createCards !== undefined) {
      if (!Array.isArray(payload.createCards)) {
        issues.push({
          path: "command.payload.createCards",
          message: "createCards must be an array.",
        });
      } else {
        for (let i = 0; i < payload.createCards.length; i += 1) {
          const card = payload.createCards[i];
          if (!card) continue;
          if (!isValidEntityId(card.id)) {
            issues.push({
              path: `command.payload.createCards[${i}].id`,
              message: "Invalid Card ID.",
            });
          }
          if (!isValidEntityId(card.deckId)) {
            issues.push({
              path: `command.payload.createCards[${i}].deckId`,
              message: "Invalid Home Deck ID.",
            });
          }
          if (typeof card.generationKey !== "string" || card.generationKey.trim().length === 0) {
            issues.push({
              path: `command.payload.createCards[${i}].generationKey`,
              message: "Invalid generationKey.",
            });
          }
          if (card.scheduling !== undefined) {
            const schedCheck = validateSchedulingState(card.scheduling);
            if (!schedCheck.ok) {
              pushPrefixedIssues(
                issues,
                `command.payload.createCards[${i}].scheduling`,
                schedCheck.issues,
              );
            }
          }
        }
      }
    }
  },

  "note.offline_author"(payload, issues) {
    if (!isValidOfflineNoteAuthoring(payload)) {
      issues.push({ path: "command.payload", message: "Invalid offline Note authoring change." });
    }
  },

  "note.offline_change"(payload, issues) {
    if (!isValidOfflineNoteChangePayload(payload)) {
      issues.push({ path: "command.payload", message: "Invalid offline Note change." });
    }
  },

  "note.edit_field"(payload, issues) {
    if (!isValidNoteFieldEditPayload(payload)) {
      issues.push({
        path: "command.payload",
        message: `A Note ID, field name, and field value are required (value up to ${MAX_OFFLINE_NOTE_FIELD_LENGTH} characters).`,
      });
    }
  },
  "note.trash": validateNoteIdOnly,

  "note.restore"(payload, issues) {
    validateNoteIdOnly(payload, issues);
    if (payload.targetDeckId !== undefined && !isValidEntityId(payload.targetDeckId)) {
      issues.push({ path: "command.payload.targetDeckId", message: "Invalid targetDeckId." });
    }
  },

  "note.bulk_update_tags"(payload, issues) {
    validateUniqueNoteIds(payload.noteIds, "command.payload.noteIds", issues);
    const hasAdd = Array.isArray(payload.addTags) && payload.addTags.length > 0;
    const hasRemove = Array.isArray(payload.removeTags) && payload.removeTags.length > 0;
    if (payload.addTags !== undefined) {
      validateTagListAtPath(payload.addTags, "command.payload.addTags", issues);
    }
    if (payload.removeTags !== undefined) {
      validateTagListAtPath(payload.removeTags, "command.payload.removeTags", issues);
    }
    if (!hasAdd && !hasRemove) {
      issues.push({
        path: "command.payload",
        message: "Provide at least one Tag to add or remove.",
      });
    }
  },

  "note.bulk_trash"(payload, issues) {
    validateUniqueNoteIds(payload.noteIds, "command.payload.noteIds", issues);
  },

  "note.bulk_change_note_type"(payload, issues) {
    validateUniqueNoteIds(payload.noteIds, "command.payload.noteIds", issues);
    if (!isValidEntityId(payload.targetNoteTypeId)) {
      issues.push({
        path: "command.payload.targetNoteTypeId",
        message: "Invalid targetNoteTypeId.",
      });
    }
    if (!payload.fieldMapping || typeof payload.fieldMapping !== "object") {
      issues.push({
        path: "command.payload.fieldMapping",
        message: "fieldMapping object is required.",
      });
    } else {
      for (const [targetField, sourceField] of Object.entries(payload.fieldMapping)) {
        if (targetField.trim().length === 0) {
          issues.push({
            path: "command.payload.fieldMapping",
            message: "Target field name cannot be empty.",
          });
        }
        if (sourceField !== null && typeof sourceField !== "string") {
          issues.push({
            path: `command.payload.fieldMapping.${targetField}`,
            message: "Mapped source field must be a string or null.",
          });
        }
      }
    }
    if (!payload.templateMapping || typeof payload.templateMapping !== "object") {
      issues.push({
        path: "command.payload.templateMapping",
        message: "templateMapping object is required.",
      });
    } else {
      const usedTargets = new Set<string>();
      for (const [sourceTplId, targetTplId] of Object.entries(payload.templateMapping)) {
        if (!isValidEntityId(sourceTplId)) {
          issues.push({
            path: `command.payload.templateMapping.${sourceTplId}`,
            message: "Invalid source Card Template ID.",
          });
        }
        if (targetTplId !== null) {
          if (!isValidEntityId(targetTplId)) {
            issues.push({
              path: `command.payload.templateMapping.${sourceTplId}`,
              message: "Invalid target Card Template ID.",
            });
          } else if (usedTargets.has(targetTplId)) {
            issues.push({
              path: `command.payload.templateMapping.${sourceTplId}`,
              message: `Multiple source Card Templates cannot map to the same target Card Template "${targetTplId}".`,
            });
          } else {
            usedTargets.add(targetTplId);
          }
        }
      }
    }
    if (
      payload.confirmOrphanCards !== undefined &&
      typeof payload.confirmOrphanCards !== "boolean"
    ) {
      issues.push({
        path: "command.payload.confirmOrphanCards",
        message: "confirmOrphanCards must be a boolean.",
      });
    }
  },

  "note.bulk_find_replace"(payload, issues) {
    validateUniqueNoteIds(payload.noteIds, "command.payload.noteIds", issues);
    if (typeof payload.find !== "string" || payload.find.length === 0) {
      issues.push({ path: "command.payload.find", message: "Find pattern cannot be empty." });
    }
    if (typeof payload.replace !== "string") {
      issues.push({ path: "command.payload.replace", message: "replace must be a string." });
    }
    if (payload.fieldName !== null && typeof payload.fieldName !== "string") {
      issues.push({
        path: "command.payload.fieldName",
        message: "fieldName must be a string or null.",
      });
    }
    if (typeof payload.useRegex !== "boolean") {
      issues.push({ path: "command.payload.useRegex", message: "useRegex must be a boolean." });
    }
    if (typeof payload.caseSensitive !== "boolean") {
      issues.push({
        path: "command.payload.caseSensitive",
        message: "caseSensitive must be a boolean.",
      });
    }
    if (
      payload.confirmOrphanCards !== undefined &&
      typeof payload.confirmOrphanCards !== "boolean"
    ) {
      issues.push({
        path: "command.payload.confirmOrphanCards",
        message: "confirmOrphanCards must be a boolean.",
      });
    }
    if (
      typeof payload.find === "string" &&
      payload.find.length > 0 &&
      typeof payload.useRegex === "boolean" &&
      typeof payload.caseSensitive === "boolean"
    ) {
      const compiled = compileFindReplacePattern({
        find: payload.find,
        useRegex: payload.useRegex,
        caseSensitive: payload.caseSensitive,
      });
      if (!compiled.ok) {
        issues.push({ path: "command.payload.find", message: compiled.error });
      }
    }
  },
};
