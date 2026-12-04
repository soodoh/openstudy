import type { DomainCommand } from "../commands";
import { normalizeTag } from "../hierarchy";
import { isValidEntityId, pushPrefixedIssues, type ValidationIssue } from "./primitives";
import { validateSchedulingState } from "./study";

export type NoteValidationCommand = Extract<
  DomainCommand,
  { type: "note.create" | "note.update" | "note.trash" | "note.restore" }
>;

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

export function validateNoteCommand(cmd: NoteValidationCommand, issues: ValidationIssue[]): void {
  switch (cmd.type) {
    case "note.create": {
      if (!isValidEntityId(cmd.payload.id)) {
        issues.push({ path: "command.payload.id", message: "Invalid Note ID." });
      }
      if (!isValidEntityId(cmd.payload.noteTypeId)) {
        issues.push({ path: "command.payload.noteTypeId", message: "Invalid noteTypeId." });
      }
      if (!cmd.payload.fields || typeof cmd.payload.fields !== "object") {
        issues.push({ path: "command.payload.fields", message: "Fields map is required." });
      }
      validateTagList(cmd.payload.tags, issues);
      if (!Array.isArray(cmd.payload.cards) || cmd.payload.cards.length === 0) {
        issues.push({
          path: "command.payload.cards",
          message: "Note must generate at least one Card.",
        });
      } else {
        for (let i = 0; i < cmd.payload.cards.length; i += 1) {
          const card = cmd.payload.cards[i];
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
              pushPrefixedIssues(
                issues,
                `command.payload.cards[${i}].scheduling`,
                schedCheck.issues,
              );
            }
          }
        }
      }
      return;
    }

    case "note.update": {
      if (!isValidEntityId(cmd.payload.id)) {
        issues.push({ path: "command.payload.id", message: "Invalid Note ID." });
      }
      if (cmd.payload.tags !== undefined) {
        validateTagList(cmd.payload.tags, issues);
      }
      return;
    }

    case "note.trash":
    case "note.restore": {
      if (!isValidEntityId(cmd.payload.id)) {
        issues.push({ path: "command.payload.id", message: "Invalid Note ID." });
      }
      return;
    }
  }
}
