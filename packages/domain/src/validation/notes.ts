import { normalizeTag } from "../hierarchy";
import {
  type CommandValidatorMap,
  isValidEntityId,
  pushPrefixedIssues,
  type ValidationIssue,
} from "./primitives";
import { validateSchedulingState } from "./study";

function validateTagList(tags: unknown, issues: ValidationIssue[]): void {
  if (!Array.isArray(tags)) {
    issues.push({ path: "command.payload.tags", message: "Tags must be an array." });
    return;
  }
  for (let i = 0; i < tags.length; i += 1) {
    const tag = tags[i];
    if (tag !== undefined && normalizeTag(tag) === null) {
      issues.push({
        path: `command.payload.tags[${i}]`,
        message: "Invalid tag (must be non-empty without internal whitespace).",
      });
    }
  }
}

function validateNoteIdOnly(payload: { readonly id: string }, issues: ValidationIssue[]): void {
  if (!isValidEntityId(payload.id)) {
    issues.push({ path: "command.payload.id", message: "Invalid Note ID." });
  }
}

export const noteCommandValidators: CommandValidatorMap<
  "note.create" | "note.update" | "note.trash" | "note.restore"
> = {
  "note.create"(payload, issues) {
    if (!isValidEntityId(payload.id)) {
      issues.push({ path: "command.payload.id", message: "Invalid Note ID." });
    }
    if (!isValidEntityId(payload.noteTypeId)) {
      issues.push({ path: "command.payload.noteTypeId", message: "Invalid noteTypeId." });
    }
    if (!payload.fields || typeof payload.fields !== "object") {
      issues.push({ path: "command.payload.fields", message: "Fields map is required." });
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

  "note.trash": validateNoteIdOnly,

  "note.restore"(payload, issues) {
    validateNoteIdOnly(payload, issues);
    if (payload.targetDeckId !== undefined && !isValidEntityId(payload.targetDeckId)) {
      issues.push({ path: "command.payload.targetDeckId", message: "Invalid targetDeckId." });
    }
  },
};
