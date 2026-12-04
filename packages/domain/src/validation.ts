import { DOMAIN_COMMAND_SCHEMA_VERSION, type DomainCommandEnvelope } from "./commands";
import { validateCollectionPresetCommand } from "./validation/collection-presets";
import { validateDeckCommand } from "./validation/decks";
import { validateNoteTypeCommand } from "./validation/note-types";
import { validateNoteCommand } from "./validation/notes";
import {
  isFiniteNumber,
  isNonNegativeInt,
  isValidEntityId,
  type ValidationIssue,
  type ValidationResult,
} from "./validation/primitives";
import { validateStudyCommand } from "./validation/study";

export {
  validateCollectionPreferences,
  validateDeckPresetConfig,
} from "./validation/collection-presets";
export { validateDeckOverrides } from "./validation/decks";
export { type NoteTypeValidationInput, validateNoteTypeInput } from "./validation/note-types";
export {
  isValidEntityId,
  isValidIanaTimezone,
  isValidStudyDay,
  type ValidationIssue,
  type ValidationResult,
} from "./validation/primitives";
export {
  type AttemptValidationInput,
  type ReviewValidationInput,
  validateAttemptInput,
  validateReviewInput,
  validateSchedulingState,
} from "./validation/study";

export function validateDomainCommandEnvelope(
  envelope: DomainCommandEnvelope,
): ValidationResult<DomainCommandEnvelope> {
  const issues: ValidationIssue[] = [];

  if (envelope.schemaVersion !== DOMAIN_COMMAND_SCHEMA_VERSION) {
    issues.push({
      path: "schemaVersion",
      message: `Unsupported command schemaVersion (expected ${DOMAIN_COMMAND_SCHEMA_VERSION}).`,
    });
  }
  if (!isValidEntityId(envelope.operationId)) {
    issues.push({ path: "operationId", message: "Invalid operationId." });
  }
  if (!isValidEntityId(envelope.collectionId)) {
    issues.push({ path: "collectionId", message: "Invalid collectionId." });
  }
  if (
    envelope.baseRevision !== undefined &&
    envelope.baseRevision !== null &&
    !isNonNegativeInt(envelope.baseRevision)
  ) {
    issues.push({ path: "baseRevision", message: "Must be a non-negative integer." });
  }
  if (envelope.issuedAt !== undefined && !isFiniteNumber(envelope.issuedAt)) {
    issues.push({ path: "issuedAt", message: "Must be a finite UTC ms timestamp." });
  }

  const cmd = envelope.command;
  if (!cmd || typeof cmd !== "object" || typeof cmd.type !== "string") {
    issues.push({ path: "command", message: "Command payload is required." });
    return { ok: false, issues };
  }

  switch (cmd.type) {
    case "collection.update_preferences":
    case "deck_preset.create":
    case "deck_preset.update":
    case "deck_preset.delete":
      validateCollectionPresetCommand(cmd, issues);
      break;

    case "deck.create":
    case "deck.rename":
    case "deck.move":
    case "deck.update":
    case "deck.trash":
    case "deck.restore":
      validateDeckCommand(cmd, issues);
      break;

    case "note_type.create":
    case "note_type.update":
      validateNoteTypeCommand(cmd, issues);
      break;

    case "note.create":
    case "note.update":
    case "note.trash":
    case "note.restore":
      validateNoteCommand(cmd, issues);
      break;

    case "card.update_scheduling":
    case "card.batch_update_scheduling":
    case "attempt.create":
    case "review.record":
    case "review.undo":
      validateStudyCommand(cmd, issues);
      break;

    default:
      issues.push({ path: "command.type", message: "Unknown domain command type." });
  }

  return issues.length === 0 ? { ok: true, value: envelope } : { ok: false, issues };
}
