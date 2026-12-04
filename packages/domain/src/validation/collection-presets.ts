import type { DomainCommand } from "../commands";
import type {
  CollectionPreferences,
  DeckPresetConfig,
  EasyDaysWeights,
  LeechAction,
  NewCardMix,
  NewSortOrder,
  ReviewSortOrder,
} from "../models";
import {
  isFiniteNumber,
  isNonNegativeInt,
  isValidEntityId,
  isValidIanaTimezone,
  pushPrefixedIssues,
  type ValidationIssue,
  type ValidationResult,
} from "./primitives";

const VALID_FSRS_WEIGHT_LENGTHS = new Set([17, 19, 21]);
const VALID_NEW_CARD_MIXES = new Set<NewCardMix>(["after_reviews", "before_reviews", "mix"]);
const VALID_NEW_SORT_ORDERS = new Set<NewSortOrder>(["sequential", "random"]);
const VALID_REVIEW_SORT_ORDERS = new Set<ReviewSortOrder>([
  "due_then_random",
  "due_then_descending_retrievability",
  "due_then_ascending_retrievability",
  "random",
]);
const VALID_LEECH_ACTIONS = new Set<LeechAction>(["suspend", "tag_only"]);
const EASY_DAY_KEYS: readonly (keyof EasyDaysWeights)[] = [
  "sun",
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
];

export type CollectionPresetValidationCommand = Extract<
  DomainCommand,
  {
    type:
      | "collection.update_preferences"
      | "deck_preset.create"
      | "deck_preset.update"
      | "deck_preset.delete";
  }
>;

export function validateCollectionPreferences(
  input: CollectionPreferences,
): ValidationResult<CollectionPreferences> {
  const issues: ValidationIssue[] = [];
  if (!isValidIanaTimezone(input.timezone)) {
    issues.push({ path: "timezone", message: "Must be a valid IANA timezone identifier." });
  }
  if (
    typeof input.dayRolloverHour !== "number" ||
    !Number.isInteger(input.dayRolloverHour) ||
    input.dayRolloverHour < 0 ||
    input.dayRolloverHour > 23
  ) {
    issues.push({
      path: "dayRolloverHour",
      message: "Must be an integer between 0 and 23.",
    });
  }
  return issues.length === 0 ? { ok: true, value: input } : { ok: false, issues };
}

export function validateDeckPresetConfig(
  input: DeckPresetConfig,
): ValidationResult<DeckPresetConfig> {
  const issues: ValidationIssue[] = [];

  if (
    !Array.isArray(input.fsrsWeights) ||
    !VALID_FSRS_WEIGHT_LENGTHS.has(input.fsrsWeights.length) ||
    !input.fsrsWeights.every((weight) => isFiniteNumber(weight) && weight >= 0)
  ) {
    issues.push({
      path: "fsrsWeights",
      message: "Must be an array of 17, 19, or 21 non-negative finite numbers.",
    });
  }

  if (
    !isFiniteNumber(input.desiredRetention) ||
    input.desiredRetention < 0.7 ||
    input.desiredRetention > 0.99
  ) {
    issues.push({
      path: "desiredRetention",
      message: "Must be a finite number between 0.70 and 0.99.",
    });
  }

  if (
    typeof input.maximumInterval !== "number" ||
    !Number.isInteger(input.maximumInterval) ||
    input.maximumInterval < 1 ||
    input.maximumInterval > 36500
  ) {
    issues.push({
      path: "maximumInterval",
      message: "Must be an integer between 1 and 36500 days.",
    });
  }

  if (typeof input.enableShortTerm !== "boolean") {
    issues.push({ path: "enableShortTerm", message: "Must be a boolean." });
  }

  if (!isNonNegativeInt(input.newPerDay)) {
    issues.push({ path: "newPerDay", message: "Must be a non-negative integer." });
  }
  if (!isNonNegativeInt(input.reviewsPerDay)) {
    issues.push({ path: "reviewsPerDay", message: "Must be a non-negative integer." });
  }
  if (typeof input.newCardsIgnoreReviewLimit !== "boolean") {
    issues.push({ path: "newCardsIgnoreReviewLimit", message: "Must be a boolean." });
  }

  if (
    !Array.isArray(input.learningStepsMinutes) ||
    !input.learningStepsMinutes.every((step) => isFiniteNumber(step) && step > 0)
  ) {
    issues.push({
      path: "learningStepsMinutes",
      message: "Must be an array of positive finite minute durations.",
    });
  }
  if (
    !Array.isArray(input.relearningStepsMinutes) ||
    !input.relearningStepsMinutes.every((step) => isFiniteNumber(step) && step > 0)
  ) {
    issues.push({
      path: "relearningStepsMinutes",
      message: "Must be an array of positive finite minute durations.",
    });
  }
  if (!isFiniteNumber(input.learnAheadMinutes) || input.learnAheadMinutes < 0) {
    issues.push({ path: "learnAheadMinutes", message: "Must be a non-negative finite number." });
  }

  if (!VALID_NEW_CARD_MIXES.has(input.newCardMix)) {
    issues.push({ path: "newCardMix", message: "Invalid newCardMix option." });
  }
  if (!VALID_NEW_SORT_ORDERS.has(input.newSortOrder)) {
    issues.push({ path: "newSortOrder", message: "Invalid newSortOrder option." });
  }
  if (!VALID_REVIEW_SORT_ORDERS.has(input.reviewSortOrder)) {
    issues.push({ path: "reviewSortOrder", message: "Invalid reviewSortOrder option." });
  }

  if (typeof input.buryNewSiblings !== "boolean") {
    issues.push({ path: "buryNewSiblings", message: "Must be a boolean." });
  }
  if (typeof input.buryReviewSiblings !== "boolean") {
    issues.push({ path: "buryReviewSiblings", message: "Must be a boolean." });
  }
  if (typeof input.buryInterdayLearningSiblings !== "boolean") {
    issues.push({ path: "buryInterdayLearningSiblings", message: "Must be a boolean." });
  }

  if (!isNonNegativeInt(input.leechThreshold)) {
    issues.push({ path: "leechThreshold", message: "Must be a non-negative integer." });
  }
  if (!VALID_LEECH_ACTIONS.has(input.leechAction)) {
    issues.push({ path: "leechAction", message: "Invalid leechAction option." });
  }
  if (
    typeof input.maxAnswerSeconds !== "number" ||
    !Number.isInteger(input.maxAnswerSeconds) ||
    input.maxAnswerSeconds < 1 ||
    input.maxAnswerSeconds > 3600
  ) {
    issues.push({
      path: "maxAnswerSeconds",
      message: "Must be an integer between 1 and 3600 seconds.",
    });
  }

  if (!input.easyDays || typeof input.easyDays !== "object") {
    issues.push({ path: "easyDays", message: "Must be a 7-day weekday multiplier map." });
  } else {
    for (const dayKey of EASY_DAY_KEYS) {
      const weight = input.easyDays[dayKey];
      if (!isFiniteNumber(weight) || weight < 0 || weight > 1) {
        issues.push({
          path: `easyDays.${dayKey}`,
          message: "Must be a finite number between 0 and 1.",
        });
      }
    }
  }

  return issues.length === 0 ? { ok: true, value: input } : { ok: false, issues };
}

export function validateCollectionPresetCommand(
  cmd: CollectionPresetValidationCommand,
  issues: ValidationIssue[],
): void {
  switch (cmd.type) {
    case "collection.update_preferences": {
      if (cmd.payload.timezone !== undefined && !isValidIanaTimezone(cmd.payload.timezone)) {
        issues.push({
          path: "command.payload.timezone",
          message: "Must be a valid IANA timezone.",
        });
      }
      if (
        cmd.payload.dayRolloverHour !== undefined &&
        (typeof cmd.payload.dayRolloverHour !== "number" ||
          !Number.isInteger(cmd.payload.dayRolloverHour) ||
          cmd.payload.dayRolloverHour < 0 ||
          cmd.payload.dayRolloverHour > 23)
      ) {
        issues.push({
          path: "command.payload.dayRolloverHour",
          message: "Must be an integer between 0 and 23.",
        });
      }
      if (cmd.payload.timezone === undefined && cmd.payload.dayRolloverHour === undefined) {
        issues.push({
          path: "command.payload",
          message: "At least one preference field must be provided.",
        });
      }
      return;
    }

    case "deck_preset.create": {
      if (!isValidEntityId(cmd.payload.id)) {
        issues.push({ path: "command.payload.id", message: "Invalid preset ID." });
      }
      if (typeof cmd.payload.name !== "string" || cmd.payload.name.trim().length === 0) {
        issues.push({ path: "command.payload.name", message: "Preset name is required." });
      }
      const configCheck = validateDeckPresetConfig(cmd.payload.config);
      if (!configCheck.ok) {
        pushPrefixedIssues(issues, "command.payload.config", configCheck.issues);
      }
      return;
    }

    case "deck_preset.update": {
      if (!isValidEntityId(cmd.payload.id)) {
        issues.push({ path: "command.payload.id", message: "Invalid preset ID." });
      }
      if (
        cmd.payload.name !== undefined &&
        (typeof cmd.payload.name !== "string" || cmd.payload.name.trim().length === 0)
      ) {
        issues.push({ path: "command.payload.name", message: "Preset name must be non-empty." });
      }
      if (cmd.payload.config !== undefined) {
        const configCheck = validateDeckPresetConfig(cmd.payload.config);
        if (!configCheck.ok) {
          pushPrefixedIssues(issues, "command.payload.config", configCheck.issues);
        }
      }
      return;
    }

    case "deck_preset.delete": {
      if (!isValidEntityId(cmd.payload.id)) {
        issues.push({ path: "command.payload.id", message: "Invalid preset ID." });
      }
      return;
    }
  }
}
