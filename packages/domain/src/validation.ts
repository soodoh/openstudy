import {
  type CardTemplateInput,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  type DomainCommandEnvelope,
} from "./commands";
import { normalizeDeckSegment, normalizeTag } from "./hierarchy";
import type {
  AttemptGradingResult,
  BuiltInNoteTypeKind,
  BuryKind,
  CardQueueState,
  CollectionPreferences,
  DeckOverrides,
  DeckPresetConfig,
  EasyDaysWeights,
  LeechAction,
  NewCardMix,
  NewSortOrder,
  NoteFieldDefinition,
  NoteFieldKind,
  NoteTypeKind,
  ReviewKind,
  ReviewRating,
  ReviewSortOrder,
  ReviewStateBeforeSnapshot,
  SchedulingState,
  StudyDay,
} from "./models";

export interface ValidationIssue {
  readonly path: string;
  readonly message: string;
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly issues: readonly ValidationIssue[] };

const STUDY_DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}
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
const VALID_CARD_QUEUE_STATES = new Set<CardQueueState>([
  "new",
  "learning",
  "review",
  "relearning",
]);
const VALID_BURY_KINDS = new Set<BuryKind>(["manual", "sibling"]);
const VALID_REVIEW_KINDS = new Set<ReviewKind>([
  "learn",
  "review",
  "relearn",
  "cram",
  "manual",
  "rescheduled",
]);
const VALID_REVIEW_RATINGS = new Set<number>([1, 2, 3, 4]);
const EASY_DAY_KEYS: readonly (keyof EasyDaysWeights)[] = [
  "sun",
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
];

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

export function isValidEntityId(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim();
  return (
    trimmed.length > 0 && trimmed.length <= 128 && trimmed === value && !hasControlChar(trimmed)
  );
}

export function isValidStudyDay(value: unknown): value is StudyDay {
  if (typeof value !== "string") {
    return false;
  }
  const match = STUDY_DAY_PATTERN.exec(value);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

export function isValidIanaTimezone(value: unknown): value is string {
  if (typeof value !== "string" || value.trim().length === 0 || value.trim() !== value) {
    return false;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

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

export function validateDeckOverrides(input: DeckOverrides): ValidationResult<DeckOverrides> {
  const issues: ValidationIssue[] = [];

  if (input.desiredRetention !== undefined && input.desiredRetention !== null) {
    if (
      !isFiniteNumber(input.desiredRetention) ||
      input.desiredRetention < 0.7 ||
      input.desiredRetention > 0.99
    ) {
      issues.push({
        path: "desiredRetention",
        message: "Must be between 0.70 and 0.99.",
      });
    }
  }

  if (input.dailyLimits !== undefined && input.dailyLimits !== null) {
    if (input.dailyLimits.newPerDay !== undefined && input.dailyLimits.newPerDay !== null) {
      if (!isNonNegativeInt(input.dailyLimits.newPerDay)) {
        issues.push({
          path: "dailyLimits.newPerDay",
          message: "Must be a non-negative integer.",
        });
      }
    }
    if (input.dailyLimits.reviewsPerDay !== undefined && input.dailyLimits.reviewsPerDay !== null) {
      if (!isNonNegativeInt(input.dailyLimits.reviewsPerDay)) {
        issues.push({
          path: "dailyLimits.reviewsPerDay",
          message: "Must be a non-negative integer.",
        });
      }
    }
    if (input.dailyLimits.studyDay !== undefined && input.dailyLimits.studyDay !== null) {
      if (!isValidStudyDay(input.dailyLimits.studyDay)) {
        issues.push({
          path: "dailyLimits.studyDay",
          message: "Must be a valid YYYY-MM-DD StudyDay.",
        });
      }
    }
  }

  if (input.examDeadline !== undefined && input.examDeadline !== null) {
    if (!isValidStudyDay(input.examDeadline.targetDate)) {
      issues.push({
        path: "examDeadline.targetDate",
        message: "Must be a valid YYYY-MM-DD StudyDay.",
      });
    }
    if (!isNonNegativeInt(input.examDeadline.leadTimeDays)) {
      issues.push({
        path: "examDeadline.leadTimeDays",
        message: "Must be a non-negative integer.",
      });
    }
  }

  return issues.length === 0 ? { ok: true, value: input } : { ok: false, issues };
}

export interface NoteTypeValidationInput {
  readonly name: string;
  readonly kind: NoteTypeKind;
  readonly builtInKind?: BuiltInNoteTypeKind | null;
  readonly css: string;
  readonly fields: readonly NoteFieldDefinition[];
  readonly cardTemplates: readonly CardTemplateInput[];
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

  if (!Array.isArray(input.fields) || input.fields.length === 0) {
    issues.push({ path: "fields", message: "Note Type must define at least one field." });
  } else {
    const fieldIds = new Set<string>();
    const fieldNames = new Set<string>();
    for (let i = 0; i < input.fields.length; i += 1) {
      const field = input.fields[i];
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

  if (!Array.isArray(input.cardTemplates) || input.cardTemplates.length === 0) {
    issues.push({
      path: "cardTemplates",
      message: "Note Type must define at least one Card Template.",
    });
  } else {
    const templateIds = new Set<string>();
    const ordinals = new Set<number>();
    for (let i = 0; i < input.cardTemplates.length; i += 1) {
      const tpl = input.cardTemplates[i];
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

  return issues.length === 0 ? { ok: true, value: input } : { ok: false, issues };
}

export function validateSchedulingState(input: SchedulingState): ValidationResult<SchedulingState> {
  const issues: ValidationIssue[] = [];

  if (!VALID_CARD_QUEUE_STATES.has(input.state)) {
    issues.push({ path: "state", message: "Invalid Card queue state." });
  }
  if (input.dueAt !== null && !isFiniteNumber(input.dueAt)) {
    issues.push({ path: "dueAt", message: "Must be null or a finite UTC ms timestamp." });
  }
  if (input.dueDay !== null && !isValidStudyDay(input.dueDay)) {
    issues.push({ path: "dueDay", message: "Must be null or a valid YYYY-MM-DD StudyDay." });
  }
  if (!isNonNegativeInt(input.newPosition)) {
    issues.push({ path: "newPosition", message: "Must be a non-negative integer." });
  }
  if (input.stepIndex !== null && !isNonNegativeInt(input.stepIndex)) {
    issues.push({ path: "stepIndex", message: "Must be null or a non-negative integer." });
  }
  if (input.stability !== null && (!isFiniteNumber(input.stability) || input.stability < 0)) {
    issues.push({ path: "stability", message: "Must be null or a non-negative finite number." });
  }
  if (input.difficulty !== null && (!isFiniteNumber(input.difficulty) || input.difficulty < 0)) {
    issues.push({ path: "difficulty", message: "Must be null or a non-negative finite number." });
  }
  if (!isNonNegativeInt(input.reps)) {
    issues.push({ path: "reps", message: "Must be a non-negative integer." });
  }
  if (!isNonNegativeInt(input.lapses)) {
    issues.push({ path: "lapses", message: "Must be a non-negative integer." });
  }
  if (
    input.scheduledDays !== null &&
    (!isFiniteNumber(input.scheduledDays) || input.scheduledDays < 0)
  ) {
    issues.push({
      path: "scheduledDays",
      message: "Must be null or a non-negative finite number.",
    });
  }
  if (input.lastReviewAt !== null && !isFiniteNumber(input.lastReviewAt)) {
    issues.push({ path: "lastReviewAt", message: "Must be null or a finite UTC ms timestamp." });
  }
  if (input.lastReviewStudyDay !== null && !isValidStudyDay(input.lastReviewStudyDay)) {
    issues.push({
      path: "lastReviewStudyDay",
      message: "Must be null or a valid YYYY-MM-DD StudyDay.",
    });
  }
  if (typeof input.suspended !== "boolean") {
    issues.push({ path: "suspended", message: "Must be a boolean." });
  }
  if (input.buriedUntilDay !== null && !isValidStudyDay(input.buriedUntilDay)) {
    issues.push({
      path: "buriedUntilDay",
      message: "Must be null or a valid YYYY-MM-DD StudyDay.",
    });
  }
  if (input.buryKind !== null && !VALID_BURY_KINDS.has(input.buryKind)) {
    issues.push({ path: "buryKind", message: "Invalid buryKind." });
  }
  if ((input.buriedUntilDay === null) !== (input.buryKind === null)) {
    issues.push({
      path: "buryKind",
      message: "buriedUntilDay and buryKind must either both be null or both be set.",
    });
  }
  if (input.filteredDeckId !== null && !isValidEntityId(input.filteredDeckId)) {
    issues.push({ path: "filteredDeckId", message: "Invalid filteredDeckId." });
  }
  if (input.filteredOrder !== null && !isNonNegativeInt(input.filteredOrder)) {
    issues.push({ path: "filteredOrder", message: "Must be null or a non-negative integer." });
  }
  if (input.filteredCramDueAt !== null && !isFiniteNumber(input.filteredCramDueAt)) {
    issues.push({
      path: "filteredCramDueAt",
      message: "Must be null or a finite UTC ms timestamp.",
    });
  }

  return issues.length === 0 ? { ok: true, value: input } : { ok: false, issues };
}

export interface AttemptValidationInput {
  readonly id: string;
  readonly cardId: string | null;
  readonly seed: string;
  readonly submittedAnswer: string;
  readonly gradingResult: AttemptGradingResult;
  readonly createdAt: number;
}

export function validateAttemptInput(
  input: AttemptValidationInput,
): ValidationResult<AttemptValidationInput> {
  const issues: ValidationIssue[] = [];

  if (!isValidEntityId(input.id)) {
    issues.push({ path: "id", message: "Invalid Attempt ID." });
  }
  if (input.cardId !== null && !isValidEntityId(input.cardId)) {
    issues.push({ path: "cardId", message: "Invalid Card ID." });
  }
  if (typeof input.seed !== "string" || input.seed.length === 0) {
    issues.push({ path: "seed", message: "Seed must be a non-empty string." });
  }
  if (typeof input.submittedAnswer !== "string") {
    issues.push({ path: "submittedAnswer", message: "Must be a string." });
  }
  if (
    !input.gradingResult ||
    typeof input.gradingResult !== "object" ||
    typeof input.gradingResult.passed !== "boolean" ||
    typeof input.gradingResult.expected !== "string" ||
    typeof input.gradingResult.submitted !== "string"
  ) {
    issues.push({ path: "gradingResult", message: "Invalid gradingResult payload." });
  }
  if (!isFiniteNumber(input.createdAt)) {
    issues.push({ path: "createdAt", message: "Must be a finite UTC ms timestamp." });
  }

  return issues.length === 0 ? { ok: true, value: input } : { ok: false, issues };
}

export interface ReviewValidationInput {
  readonly id: string;
  readonly cardId: string | null;
  readonly attemptId: string | null;
  readonly reviewedAt: number;
  readonly studyDay: StudyDay;
  readonly kind: ReviewKind;
  readonly rating: ReviewRating | null;
  readonly durationMs: number;
  readonly cardStateBefore: CardQueueState | null;
  readonly scheduledDaysBefore: number | null;
  readonly elapsedDays: number | null;
  readonly undoneAt: number | null;
  readonly stateBefore: ReviewStateBeforeSnapshot;
}

export function validateReviewInput(
  input: ReviewValidationInput,
): ValidationResult<ReviewValidationInput> {
  const issues: ValidationIssue[] = [];

  if (!isValidEntityId(input.id)) {
    issues.push({ path: "id", message: "Invalid Review ID." });
  }
  if (input.cardId !== null && !isValidEntityId(input.cardId)) {
    issues.push({ path: "cardId", message: "Invalid Card ID." });
  }
  if (input.attemptId !== null && !isValidEntityId(input.attemptId)) {
    issues.push({ path: "attemptId", message: "Invalid Attempt ID." });
  }
  if (!isFiniteNumber(input.reviewedAt)) {
    issues.push({ path: "reviewedAt", message: "Must be a finite UTC ms timestamp." });
  }
  if (!isValidStudyDay(input.studyDay)) {
    issues.push({ path: "studyDay", message: "Must be a valid YYYY-MM-DD StudyDay." });
  }
  if (!VALID_REVIEW_KINDS.has(input.kind)) {
    issues.push({ path: "kind", message: "Invalid Review kind." });
  }
  if (input.rating !== null && !VALID_REVIEW_RATINGS.has(input.rating)) {
    issues.push({ path: "rating", message: "Rating must be 1, 2, 3, 4, or null." });
  }
  if (!isNonNegativeInt(input.durationMs)) {
    issues.push({ path: "durationMs", message: "Must be a non-negative integer." });
  }
  if (input.cardStateBefore !== null && !VALID_CARD_QUEUE_STATES.has(input.cardStateBefore)) {
    issues.push({ path: "cardStateBefore", message: "Invalid cardStateBefore." });
  }
  if (
    input.scheduledDaysBefore !== null &&
    (!isFiniteNumber(input.scheduledDaysBefore) || input.scheduledDaysBefore < 0)
  ) {
    issues.push({
      path: "scheduledDaysBefore",
      message: "Must be null or a non-negative finite number.",
    });
  }
  if (input.elapsedDays !== null && (!isFiniteNumber(input.elapsedDays) || input.elapsedDays < 0)) {
    issues.push({ path: "elapsedDays", message: "Must be null or a non-negative finite number." });
  }
  if (input.undoneAt !== null && !isFiniteNumber(input.undoneAt)) {
    issues.push({ path: "undoneAt", message: "Must be null or a finite UTC ms timestamp." });
  }

  if (!input.stateBefore || typeof input.stateBefore !== "object") {
    issues.push({ path: "stateBefore", message: "Must provide a stateBefore snapshot." });
  } else {
    const schedCheck = validateSchedulingState(input.stateBefore.scheduling);
    if (!schedCheck.ok) {
      for (const issue of schedCheck.issues) {
        issues.push({ path: `stateBefore.scheduling.${issue.path}`, message: issue.message });
      }
    }
    if (
      !Array.isArray(input.stateBefore.buriedSiblingIds) ||
      !input.stateBefore.buriedSiblingIds.every((id) => isValidEntityId(id))
    ) {
      issues.push({
        path: "stateBefore.buriedSiblingIds",
        message: "Must be an array of valid Card IDs.",
      });
    }
    if (typeof input.stateBefore.addedLeechTag !== "boolean") {
      issues.push({ path: "stateBefore.addedLeechTag", message: "Must be a boolean." });
    }
  }

  return issues.length === 0 ? { ok: true, value: input } : { ok: false, issues };
}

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
      break;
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
        for (const issue of configCheck.issues) {
          issues.push({ path: `command.payload.config.${issue.path}`, message: issue.message });
        }
      }
      break;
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
          for (const issue of configCheck.issues) {
            issues.push({ path: `command.payload.config.${issue.path}`, message: issue.message });
          }
        }
      }
      break;
    }

    case "deck_preset.delete": {
      if (!isValidEntityId(cmd.payload.id)) {
        issues.push({ path: "command.payload.id", message: "Invalid preset ID." });
      }
      break;
    }

    case "deck.create": {
      if (!isValidEntityId(cmd.payload.id)) {
        issues.push({ path: "command.payload.id", message: "Invalid Deck ID." });
      }
      if (cmd.payload.parentDeckId !== null && !isValidEntityId(cmd.payload.parentDeckId)) {
        issues.push({ path: "command.payload.parentDeckId", message: "Invalid parentDeckId." });
      }
      if (normalizeDeckSegment(cmd.payload.name) === null) {
        issues.push({
          path: "command.payload.name",
          message: "Deck name must be non-empty and must not contain '::'.",
        });
      }
      if (!isValidEntityId(cmd.payload.presetId)) {
        issues.push({ path: "command.payload.presetId", message: "Invalid presetId." });
      }
      if (cmd.payload.overrides !== undefined) {
        const check = validateDeckOverrides(cmd.payload.overrides);
        if (!check.ok) {
          for (const issue of check.issues) {
            issues.push({
              path: `command.payload.overrides.${issue.path}`,
              message: issue.message,
            });
          }
        }
      }
      break;
    }

    case "deck.rename": {
      if (!isValidEntityId(cmd.payload.id)) {
        issues.push({ path: "command.payload.id", message: "Invalid Deck ID." });
      }
      if (normalizeDeckSegment(cmd.payload.name) === null) {
        issues.push({
          path: "command.payload.name",
          message: "Deck name must be non-empty and must not contain '::'.",
        });
      }
      break;
    }

    case "deck.move": {
      if (!isValidEntityId(cmd.payload.id)) {
        issues.push({ path: "command.payload.id", message: "Invalid Deck ID." });
      }
      if (cmd.payload.parentDeckId !== null && !isValidEntityId(cmd.payload.parentDeckId)) {
        issues.push({ path: "command.payload.parentDeckId", message: "Invalid parentDeckId." });
      }
      break;
    }

    case "deck.update": {
      if (!isValidEntityId(cmd.payload.id)) {
        issues.push({ path: "command.payload.id", message: "Invalid Deck ID." });
      }
      if (cmd.payload.presetId !== undefined && !isValidEntityId(cmd.payload.presetId)) {
        issues.push({ path: "command.payload.presetId", message: "Invalid presetId." });
      }
      if (cmd.payload.overrides !== undefined) {
        const check = validateDeckOverrides(cmd.payload.overrides);
        if (!check.ok) {
          for (const issue of check.issues) {
            issues.push({
              path: `command.payload.overrides.${issue.path}`,
              message: issue.message,
            });
          }
        }
      }
      break;
    }

    case "deck.trash":
    case "deck.restore": {
      if (!isValidEntityId(cmd.payload.id)) {
        issues.push({ path: "command.payload.id", message: "Invalid Deck ID." });
      }
      break;
    }

    case "note_type.create": {
      if (!isValidEntityId(cmd.payload.id)) {
        issues.push({ path: "command.payload.id", message: "Invalid Note Type ID." });
      }
      const check = validateNoteTypeInput(cmd.payload);
      if (!check.ok) {
        for (const issue of check.issues) {
          issues.push({ path: `command.payload.${issue.path}`, message: issue.message });
        }
      }
      break;
    }

    case "note_type.update": {
      if (!isValidEntityId(cmd.payload.id)) {
        issues.push({ path: "command.payload.id", message: "Invalid Note Type ID." });
      }
      if (
        cmd.payload.name !== undefined &&
        (typeof cmd.payload.name !== "string" || cmd.payload.name.trim().length === 0)
      ) {
        issues.push({ path: "command.payload.name", message: "Invalid Note Type name." });
      }
      break;
    }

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
      if (!Array.isArray(cmd.payload.tags)) {
        issues.push({ path: "command.payload.tags", message: "Tags must be an array." });
      } else {
        for (let i = 0; i < cmd.payload.tags.length; i += 1) {
          const tag = cmd.payload.tags[i];
          if (tag !== undefined && normalizeTag(tag) === null) {
            issues.push({
              path: `command.payload.tags[${i}]`,
              message: "Invalid tag (must be non-empty without internal whitespace).",
            });
          }
        }
      }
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
              for (const issue of schedCheck.issues) {
                issues.push({
                  path: `command.payload.cards[${i}].scheduling.${issue.path}`,
                  message: issue.message,
                });
              }
            }
          }
        }
      }
      break;
    }

    case "note.update": {
      if (!isValidEntityId(cmd.payload.id)) {
        issues.push({ path: "command.payload.id", message: "Invalid Note ID." });
      }
      if (cmd.payload.tags !== undefined) {
        if (!Array.isArray(cmd.payload.tags)) {
          issues.push({ path: "command.payload.tags", message: "Tags must be an array." });
        } else {
          for (let i = 0; i < cmd.payload.tags.length; i += 1) {
            const tag = cmd.payload.tags[i];
            if (tag !== undefined && normalizeTag(tag) === null) {
              issues.push({
                path: `command.payload.tags[${i}]`,
                message: "Invalid tag (must be non-empty without internal whitespace).",
              });
            }
          }
        }
      }
      break;
    }

    case "note.trash":
    case "note.restore": {
      if (!isValidEntityId(cmd.payload.id)) {
        issues.push({ path: "command.payload.id", message: "Invalid Note ID." });
      }
      break;
    }

    case "card.update_scheduling": {
      if (!isValidEntityId(cmd.payload.id)) {
        issues.push({ path: "command.payload.id", message: "Invalid Card ID." });
      }
      if (cmd.payload.deckId !== undefined && !isValidEntityId(cmd.payload.deckId)) {
        issues.push({ path: "command.payload.deckId", message: "Invalid deckId." });
      }
      const schedCheck = validateSchedulingState(cmd.payload.scheduling);
      if (!schedCheck.ok) {
        for (const issue of schedCheck.issues) {
          issues.push({ path: `command.payload.scheduling.${issue.path}`, message: issue.message });
        }
      }
      break;
    }

    case "card.batch_update_scheduling": {
      if (!Array.isArray(cmd.payload.updates) || cmd.payload.updates.length === 0) {
        issues.push({
          path: "command.payload.updates",
          message: "At least one Card scheduling update is required.",
        });
      } else {
        for (let i = 0; i < cmd.payload.updates.length; i += 1) {
          const item = cmd.payload.updates[i];
          if (!item) continue;
          if (!isValidEntityId(item.id)) {
            issues.push({
              path: `command.payload.updates[${i}].id`,
              message: "Invalid Card ID.",
            });
          }
          const schedCheck = validateSchedulingState(item.scheduling);
          if (!schedCheck.ok) {
            for (const issue of schedCheck.issues) {
              issues.push({
                path: `command.payload.updates[${i}].scheduling.${issue.path}`,
                message: issue.message,
              });
            }
          }
        }
      }
      break;
    }

    case "attempt.create": {
      const check = validateAttemptInput({
        id: cmd.payload.id,
        cardId: cmd.payload.cardId,
        seed: cmd.payload.seed,
        submittedAnswer: cmd.payload.submittedAnswer,
        gradingResult: cmd.payload.gradingResult,
        createdAt: cmd.payload.createdAt ?? 0,
      });
      if (!check.ok) {
        for (const issue of check.issues) {
          issues.push({ path: `command.payload.${issue.path}`, message: issue.message });
        }
      }
      break;
    }

    case "review.record": {
      const revCheck = validateReviewInput({
        id: cmd.payload.id,
        cardId: cmd.payload.cardId,
        attemptId: cmd.payload.attemptId,
        reviewedAt: cmd.payload.reviewedAt,
        studyDay: cmd.payload.studyDay,
        kind: cmd.payload.kind,
        rating: cmd.payload.rating,
        durationMs: cmd.payload.durationMs,
        cardStateBefore: cmd.payload.cardStateBefore,
        scheduledDaysBefore: cmd.payload.scheduledDaysBefore,
        elapsedDays: cmd.payload.elapsedDays,
        undoneAt: null,
        stateBefore: cmd.payload.stateBefore,
      });
      if (!revCheck.ok) {
        for (const issue of revCheck.issues) {
          issues.push({ path: `command.payload.${issue.path}`, message: issue.message });
        }
      }
      const nextCheck = validateSchedulingState(cmd.payload.nextScheduling);
      if (!nextCheck.ok) {
        for (const issue of nextCheck.issues) {
          issues.push({
            path: `command.payload.nextScheduling.${issue.path}`,
            message: issue.message,
          });
        }
      }
      if (cmd.payload.burySiblings) {
        if (!isValidStudyDay(cmd.payload.burySiblings.untilDay)) {
          issues.push({
            path: "command.payload.burySiblings.untilDay",
            message: "Must be a valid YYYY-MM-DD StudyDay.",
          });
        }
        if (
          !Array.isArray(cmd.payload.burySiblings.cardIds) ||
          !cmd.payload.burySiblings.cardIds.every((id) => isValidEntityId(id))
        ) {
          issues.push({
            path: "command.payload.burySiblings.cardIds",
            message: "Must be an array of valid Card IDs.",
          });
        }
      }
      break;
    }

    case "review.undo": {
      if (!isValidEntityId(cmd.payload.reviewId)) {
        issues.push({ path: "command.payload.reviewId", message: "Invalid reviewId." });
      }
      if (cmd.payload.undoneAt !== undefined && !isFiniteNumber(cmd.payload.undoneAt)) {
        issues.push({
          path: "command.payload.undoneAt",
          message: "Must be a finite UTC ms timestamp.",
        });
      }
      break;
    }

    default:
      issues.push({ path: "command.type", message: "Unknown domain command type." });
  }

  return issues.length === 0 ? { ok: true, value: envelope } : { ok: false, issues };
}
