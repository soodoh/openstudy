import {
  DOMAIN_COMMAND_SCHEMA_VERSION,
  type DomainCommand,
  type DomainCommandEnvelope,
} from "./commands";
import { collectionPresetCommandValidators } from "./validation/collection-presets";
import { deckCommandValidators } from "./validation/decks";
import { filteredDeckCommandValidators } from "./validation/filtered-decks";
import { mediaCommandValidators } from "./validation/media";
import { noteTypeCommandValidators } from "./validation/note-types";
import { noteCommandValidators } from "./validation/notes";
import {
  type CommandValidatorMap,
  isFiniteNumber,
  isNonNegativeInt,
  isValidEntityId,
  type ValidationIssue,
  type ValidationResult,
} from "./validation/primitives";
import { studyCommandValidators } from "./validation/study";
import { studySettingsCommandValidators } from "./validation/study-settings";
import { trashCommandValidators } from "./validation/trash";

export {
  validateCleanupPreferences,
  validateCollectionPreferences,
  validateCollectionUiPreferencesPatch,
  validateDeckPresetConfig,
} from "./validation/collection-presets";
export { validateDeckOverrides } from "./validation/decks";
export {
  validateFilteredDeckCramDelays,
  validateFilteredDeckFilter,
  validateFilteredDeckFilters,
} from "./validation/filtered-decks";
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

const COMMAND_VALIDATORS: CommandValidatorMap = {
  ...collectionPresetCommandValidators,
  ...deckCommandValidators,
  ...filteredDeckCommandValidators,
  ...mediaCommandValidators,
  ...noteTypeCommandValidators,
  ...noteCommandValidators,
  ...studyCommandValidators,
  ...studySettingsCommandValidators,
  ...trashCommandValidators,
};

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

  if (
    (cmd.type === "note.edit_field" ||
      cmd.type === "note.offline_change" ||
      cmd.type === "study_settings.offline_change" ||
      cmd.type === "trash.offline_change") &&
    (typeof envelope.baseRevision !== "number" || !Number.isSafeInteger(envelope.baseRevision))
  ) {
    issues.push({
      path: "baseRevision",
      message: "A base revision is required for an offline change.",
    });
  }

  if (!Object.hasOwn(COMMAND_VALIDATORS, cmd.type)) {
    issues.push({ path: "command.type", message: "Unknown domain command type." });
  } else {
    const validate = COMMAND_VALIDATORS[cmd.type] as (
      payload: DomainCommand["payload"],
      targetIssues: ValidationIssue[],
    ) => void;
    validate(cmd.payload, issues);
  }

  return issues.length === 0 ? { ok: true, value: envelope } : { ok: false, issues };
}
