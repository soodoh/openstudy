import { isValidOfflineTrashPayload } from "../collection-sync";
import {
  type CommandValidatorMap,
  isFiniteNumber,
  isValidEntityId,
  type ValidationIssue,
} from "./primitives";

function validateEntityIdArray(
  values: unknown,
  path: string,
  label: string,
  issues: ValidationIssue[],
): number {
  if (values === undefined) {
    return 0;
  }
  if (!Array.isArray(values)) {
    issues.push({ path, message: `${label} must be an array.` });
    return 0;
  }
  for (let i = 0; i < values.length; i += 1) {
    if (!isValidEntityId(values[i])) {
      issues.push({ path: `${path}[${i}]`, message: `Invalid ${label} entry.` });
    }
  }
  return values.length;
}

export const trashCommandValidators: CommandValidatorMap<
  "card.trash" | "card.restore" | "trash.offline_change" | "trash.purge_items" | "trash.empty"
> = {
  "trash.offline_change"(payload, issues) {
    if (!isValidOfflineTrashPayload(payload)) {
      issues.push({ path: "command.payload", message: "Invalid offline Trash change." });
    }
  },

  "card.trash"(payload, issues) {
    if (!isValidEntityId(payload.id)) {
      issues.push({ path: "command.payload.id", message: "Invalid Card ID." });
    }
  },

  "card.restore"(payload, issues) {
    if (!isValidEntityId(payload.id)) {
      issues.push({ path: "command.payload.id", message: "Invalid Card ID." });
    }
    if (payload.targetDeckId !== undefined && !isValidEntityId(payload.targetDeckId)) {
      issues.push({ path: "command.payload.targetDeckId", message: "Invalid targetDeckId." });
    }
  },

  "trash.purge_items"(payload, issues) {
    const noteCount = validateEntityIdArray(
      payload.noteIds,
      "command.payload.noteIds",
      "Note ID",
      issues,
    );
    const cardCount = validateEntityIdArray(
      payload.cardIds,
      "command.payload.cardIds",
      "Card ID",
      issues,
    );
    const deckCount = validateEntityIdArray(
      payload.deckIds,
      "command.payload.deckIds",
      "Deck ID",
      issues,
    );
    if (noteCount + cardCount + deckCount === 0) {
      issues.push({
        path: "command.payload",
        message: "At least one trashed Note, Card, or Deck ID must be provided for purge.",
      });
    }
  },

  "trash.empty"(payload, issues) {
    if (
      payload.olderThanOrEqualTo !== undefined &&
      (!isFiniteNumber(payload.olderThanOrEqualTo) || payload.olderThanOrEqualTo < 0)
    ) {
      issues.push({
        path: "command.payload.olderThanOrEqualTo",
        message: "Must be a non-negative finite UTC ms timestamp.",
      });
    }
  },
};
