import { BROWSER_CARD_COLUMN_KEYS, BROWSER_NOTE_COLUMN_KEYS } from "../defaults";
import type {
  CleanupPreferences,
  CollectionPreferences,
  CollectionUiPreferencesPatch,
  DeckPresetConfig,
  EasyDaysWeights,
  LeechAction,
  NewCardMix,
  NewSortOrder,
  RescheduleMode,
  ReviewSortOrder,
} from "../models";
import {
  type CommandValidatorMap,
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
  "ascending_intervals",
  "descending_intervals",
  "random",
]);
const VALID_RESCHEDULE_MODES = new Set<RescheduleMode>(["memory_state", "replay_history"]);
const VALID_LEECH_ACTIONS = new Set<LeechAction>(["suspend", "tag_only"]);
const VALID_BROWSER_CARD_COLUMNS = new Set<string>(BROWSER_CARD_COLUMN_KEYS);
const VALID_BROWSER_NOTE_COLUMNS = new Set<string>(BROWSER_NOTE_COLUMN_KEYS);
const VALID_BROWSER_SORT_DIRECTIONS = new Set<string>(["asc", "desc"]);
const VALID_BROWSER_INSPECTOR_POSITIONS = new Set<string>(["right", "bottom"]);
const EASY_DAY_KEYS: readonly (keyof EasyDaysWeights)[] = [
  "sun",
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
];

export function validateCollectionPreferences(
  input: CollectionPreferences,
): ValidationResult<CollectionPreferences> {
  const issues: ValidationIssue[] = [];
  if (!isValidIanaTimezone(input.timezone)) {
    issues.push({ path: "timezone", message: "Must be a valid IANA timezone identifier." });
  }
  if (typeof input.timezoneAutomatic !== "boolean") {
    issues.push({ path: "timezoneAutomatic", message: "Must be a boolean." });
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

export function validateCleanupPreferences(
  input: CleanupPreferences,
): ValidationResult<CleanupPreferences> {
  const issues: ValidationIssue[] = [];
  if (
    typeof input.trashRetentionDays !== "number" ||
    !Number.isInteger(input.trashRetentionDays) ||
    input.trashRetentionDays < 1 ||
    input.trashRetentionDays > 3650
  ) {
    issues.push({
      path: "trashRetentionDays",
      message: "Must be an integer between 1 and 3650 days.",
    });
  }
  if (typeof input.unusedMediaCleanupEnabled !== "boolean") {
    issues.push({
      path: "unusedMediaCleanupEnabled",
      message: "Must be a boolean.",
    });
  }
  if (
    typeof input.unusedMediaCleanupHour !== "number" ||
    !Number.isInteger(input.unusedMediaCleanupHour) ||
    input.unusedMediaCleanupHour < 0 ||
    input.unusedMediaCleanupHour > 23
  ) {
    issues.push({
      path: "unusedMediaCleanupHour",
      message: "Must be an integer between 0 and 23.",
    });
  }
  if (
    typeof input.unusedMediaGraceHours !== "number" ||
    !Number.isInteger(input.unusedMediaGraceHours) ||
    input.unusedMediaGraceHours < 1 ||
    input.unusedMediaGraceHours > 720
  ) {
    issues.push({
      path: "unusedMediaGraceHours",
      message: "Must be an integer between 1 and 720 hours.",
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

function validateColumnKeyList(
  raw: unknown,
  allowed: ReadonlySet<string>,
  path: string,
  issues: ValidationIssue[],
): void {
  if (!Array.isArray(raw) || raw.length === 0) {
    issues.push({ path, message: "Must be a non-empty array of valid column keys." });
    return;
  }
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i += 1) {
    const key = raw[i];
    if (typeof key !== "string" || !allowed.has(key)) {
      issues.push({ path: `${path}[${i}]`, message: `Unknown column key "${String(key)}".` });
    } else if (seen.has(key)) {
      issues.push({ path: `${path}[${i}]`, message: `Duplicate column key "${key}".` });
    } else {
      seen.add(key);
    }
  }
}

export function validateCollectionUiPreferencesPatch(
  input: CollectionUiPreferencesPatch,
): ValidationResult<CollectionUiPreferencesPatch> {
  const issues: ValidationIssue[] = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    issues.push({ path: "", message: "Must be a UI preferences patch object." });
    return { ok: false, issues };
  }

  let hasAnyField = false;

  if (input.browser !== undefined) {
    if (!input.browser || typeof input.browser !== "object" || Array.isArray(input.browser)) {
      issues.push({ path: "browser", message: "Must be a Browser preferences object." });
    } else {
      const browser = input.browser;
      if (browser.cardsVisibleColumns !== undefined) {
        hasAnyField = true;
        validateColumnKeyList(
          browser.cardsVisibleColumns,
          VALID_BROWSER_CARD_COLUMNS,
          "browser.cardsVisibleColumns",
          issues,
        );
      }
      if (browser.notesVisibleColumns !== undefined) {
        hasAnyField = true;
        validateColumnKeyList(
          browser.notesVisibleColumns,
          VALID_BROWSER_NOTE_COLUMNS,
          "browser.notesVisibleColumns",
          issues,
        );
      }
      if (browser.cardsSortBy !== undefined) {
        hasAnyField = true;
        if (
          typeof browser.cardsSortBy !== "string" ||
          !VALID_BROWSER_CARD_COLUMNS.has(browser.cardsSortBy)
        ) {
          issues.push({ path: "browser.cardsSortBy", message: "Invalid Cards sort column." });
        }
      }
      if (browser.cardsSortDirection !== undefined) {
        hasAnyField = true;
        if (
          typeof browser.cardsSortDirection !== "string" ||
          !VALID_BROWSER_SORT_DIRECTIONS.has(browser.cardsSortDirection)
        ) {
          issues.push({
            path: "browser.cardsSortDirection",
            message: 'Must be "asc" or "desc".',
          });
        }
      }
      if (browser.notesSortBy !== undefined) {
        hasAnyField = true;
        if (
          typeof browser.notesSortBy !== "string" ||
          !VALID_BROWSER_NOTE_COLUMNS.has(browser.notesSortBy)
        ) {
          issues.push({ path: "browser.notesSortBy", message: "Invalid Notes sort column." });
        }
      }
      if (browser.notesSortDirection !== undefined) {
        hasAnyField = true;
        if (
          typeof browser.notesSortDirection !== "string" ||
          !VALID_BROWSER_SORT_DIRECTIONS.has(browser.notesSortDirection)
        ) {
          issues.push({
            path: "browser.notesSortDirection",
            message: 'Must be "asc" or "desc".',
          });
        }
      }
      if (browser.inspectorPosition !== undefined) {
        hasAnyField = true;
        if (
          typeof browser.inspectorPosition !== "string" ||
          !VALID_BROWSER_INSPECTOR_POSITIONS.has(browser.inspectorPosition)
        ) {
          issues.push({
            path: "browser.inspectorPosition",
            message: 'Must be "right" or "bottom".',
          });
        }
      }
    }
  }

  if (input.study !== undefined) {
    if (!input.study || typeof input.study !== "object" || Array.isArray(input.study)) {
      issues.push({ path: "study", message: "Must be a Study preferences object." });
    } else {
      const study = input.study;
      const studyBooleanKeys = [
        "showRemainingCounts",
        "showNextIntervals",
        "showReviewTimer",
        "swipeGesturesEnabled",
        "wakeLockEnabled",
      ] as const;
      for (const key of studyBooleanKeys) {
        if (study[key] !== undefined) {
          hasAnyField = true;
          if (typeof study[key] !== "boolean") {
            issues.push({ path: `study.${key}`, message: "Must be a boolean." });
          }
        }
      }
    }
  }

  if (!hasAnyField && issues.length === 0) {
    issues.push({ path: "", message: "At least one UI preference field must be provided." });
  }

  return issues.length === 0 ? { ok: true, value: input } : { ok: false, issues };
}

export const collectionPresetCommandValidators: CommandValidatorMap<
  | "collection.update_preferences"
  | "deck_preset.create"
  | "deck_preset.update"
  | "deck_preset.delete"
  | "deck_preset.reschedule_cards"
> = {
  "collection.update_preferences"(payload, issues) {
    if (payload.timezone !== undefined && !isValidIanaTimezone(payload.timezone)) {
      issues.push({
        path: "command.payload.timezone",
        message: "Must be a valid IANA timezone.",
      });
    }
    if (payload.timezoneAutomatic !== undefined && typeof payload.timezoneAutomatic !== "boolean") {
      issues.push({
        path: "command.payload.timezoneAutomatic",
        message: "Must be a boolean.",
      });
    }
    if (payload.automaticUpdate !== undefined) {
      if (payload.automaticUpdate !== true) {
        issues.push({
          path: "command.payload.automaticUpdate",
          message: "Must be true when provided.",
        });
      } else {
        if (payload.timezone === undefined) {
          issues.push({
            path: "command.payload.timezone",
            message: "Automatic time zone updates require a timezone.",
          });
        }
        if (
          payload.timezoneAutomatic !== undefined ||
          payload.dayRolloverHour !== undefined ||
          payload.trashRetentionDays !== undefined ||
          payload.unusedMediaCleanupEnabled !== undefined ||
          payload.unusedMediaCleanupHour !== undefined ||
          payload.unusedMediaGraceHours !== undefined ||
          payload.uiPreferences !== undefined
        ) {
          issues.push({
            path: "command.payload.automaticUpdate",
            message: "Automatic time zone updates may only specify timezone.",
          });
        }
      }
    }
    if (
      payload.dayRolloverHour !== undefined &&
      (typeof payload.dayRolloverHour !== "number" ||
        !Number.isInteger(payload.dayRolloverHour) ||
        payload.dayRolloverHour < 0 ||
        payload.dayRolloverHour > 23)
    ) {
      issues.push({
        path: "command.payload.dayRolloverHour",
        message: "Must be an integer between 0 and 23.",
      });
    }
    if (
      payload.trashRetentionDays !== undefined &&
      (typeof payload.trashRetentionDays !== "number" ||
        !Number.isInteger(payload.trashRetentionDays) ||
        payload.trashRetentionDays < 1 ||
        payload.trashRetentionDays > 3650)
    ) {
      issues.push({
        path: "command.payload.trashRetentionDays",
        message: "Must be an integer between 1 and 3650 days.",
      });
    }
    if (
      payload.unusedMediaCleanupEnabled !== undefined &&
      typeof payload.unusedMediaCleanupEnabled !== "boolean"
    ) {
      issues.push({
        path: "command.payload.unusedMediaCleanupEnabled",
        message: "Must be a boolean.",
      });
    }
    if (
      payload.unusedMediaCleanupHour !== undefined &&
      (typeof payload.unusedMediaCleanupHour !== "number" ||
        !Number.isInteger(payload.unusedMediaCleanupHour) ||
        payload.unusedMediaCleanupHour < 0 ||
        payload.unusedMediaCleanupHour > 23)
    ) {
      issues.push({
        path: "command.payload.unusedMediaCleanupHour",
        message: "Must be an integer between 0 and 23.",
      });
    }
    if (
      payload.unusedMediaGraceHours !== undefined &&
      (typeof payload.unusedMediaGraceHours !== "number" ||
        !Number.isInteger(payload.unusedMediaGraceHours) ||
        payload.unusedMediaGraceHours < 1 ||
        payload.unusedMediaGraceHours > 720)
    ) {
      issues.push({
        path: "command.payload.unusedMediaGraceHours",
        message: "Must be an integer between 1 and 720 hours.",
      });
    }
    if (payload.uiPreferences !== undefined) {
      const uiCheck = validateCollectionUiPreferencesPatch(payload.uiPreferences);
      if (!uiCheck.ok) {
        pushPrefixedIssues(issues, "command.payload.uiPreferences", uiCheck.issues);
      }
    }
    if (
      payload.timezone === undefined &&
      payload.timezoneAutomatic === undefined &&
      payload.dayRolloverHour === undefined &&
      payload.trashRetentionDays === undefined &&
      payload.unusedMediaCleanupEnabled === undefined &&
      payload.unusedMediaCleanupHour === undefined &&
      payload.unusedMediaGraceHours === undefined &&
      payload.uiPreferences === undefined
    ) {
      issues.push({
        path: "command.payload",
        message: "At least one preference field must be provided.",
      });
    }
  },

  "deck_preset.create"(payload, issues) {
    if (!isValidEntityId(payload.id)) {
      issues.push({ path: "command.payload.id", message: "Invalid preset ID." });
    }
    if (typeof payload.name !== "string" || payload.name.trim().length === 0) {
      issues.push({ path: "command.payload.name", message: "Preset name is required." });
    }
    const configCheck = validateDeckPresetConfig(payload.config);
    if (!configCheck.ok) {
      pushPrefixedIssues(issues, "command.payload.config", configCheck.issues);
    }
  },

  "deck_preset.update"(payload, issues) {
    if (!isValidEntityId(payload.id)) {
      issues.push({ path: "command.payload.id", message: "Invalid preset ID." });
    }
    if (
      payload.name !== undefined &&
      (typeof payload.name !== "string" || payload.name.trim().length === 0)
    ) {
      issues.push({ path: "command.payload.name", message: "Preset name must be non-empty." });
    }
    if (payload.config !== undefined) {
      const configCheck = validateDeckPresetConfig(payload.config);
      if (!configCheck.ok) {
        pushPrefixedIssues(issues, "command.payload.config", configCheck.issues);
      }
    }
  },

  "deck_preset.delete"(payload, issues) {
    if (!isValidEntityId(payload.id)) {
      issues.push({ path: "command.payload.id", message: "Invalid preset ID." });
    }
  },

  "deck_preset.reschedule_cards"(payload, issues) {
    if (!isValidEntityId(payload.presetId)) {
      issues.push({ path: "command.payload.presetId", message: "Invalid presetId." });
    }
    if (!VALID_RESCHEDULE_MODES.has(payload.mode)) {
      issues.push({
        path: "command.payload.mode",
        message: 'Must be "memory_state" or "replay_history".',
      });
    }
  },
};
