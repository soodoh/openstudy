import type { BulkCardStateAction, StudyActionScope } from "../commands";
import type {
  AttemptGradingResult,
  BuryKind,
  CardQueueState,
  ReviewKind,
  ReviewRating,
  ReviewStateBeforeSnapshot,
  SchedulingState,
  StudyDay,
} from "../models";
import {
  type CommandValidatorMap,
  isFiniteNumber,
  isNonNegativeInt,
  isValidEntityId,
  isValidStudyDay,
  MAX_PENDING_CHANGE_DEPENDENCIES,
  pushPrefixedIssues,
  type ValidationIssue,
  type ValidationResult,
} from "./primitives";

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
const VALID_BULK_CARD_STATE_ACTIONS = new Set<BulkCardStateAction>([
  "suspend",
  "unsuspend",
  "bury",
  "unbury",
]);
const VALID_STUDY_ACTION_SCOPES = new Set<StudyActionScope>(["card", "note"]);
const MAX_DUE_OFFSET_DAYS = 36_500;
const REVIEW_RATE_KEYS: ReadonlySet<string> = new Set<
  keyof Extract<import("../commands").DomainCommand, { type: "review.rate" }>["payload"]
>(["cardId", "rating", "durationMs", "attemptId", "filteredDeckId", "targetDeckId", "studyEarly"]);

type OfflineRatingPayload = Extract<
  import("../commands").DomainCommand,
  { type: "review.offline_rate" }
>["payload"];

export function isOfflineRatingPayload(value: unknown): value is OfflineRatingPayload {
  if (!value || typeof value !== "object") return false;
  const p = value as Partial<OfflineRatingPayload>;
  return (
    isValidEntityId(p.id) &&
    isValidEntityId(p.cardId) &&
    isValidEntityId(p.targetDeckId) &&
    isNonNegativeInt(p.reviewedAt) &&
    isValidStudyDay(p.studyDay) &&
    typeof p.rating === "number" &&
    VALID_REVIEW_RATINGS.has(p.rating) &&
    isNonNegativeInt(p.durationMs) &&
    typeof p.studyEarly === "boolean" &&
    typeof p.before === "string" &&
    p.before.length <= 4096 &&
    typeof p.rules === "string" &&
    p.rules.length <= 65_536 &&
    Array.isArray(p.buriedSiblingIds) &&
    p.buriedSiblingIds.length <= 1000 &&
    p.buriedSiblingIds.every(isValidEntityId) &&
    (p.dayLoad === undefined || isRatingDayLoad(p.dayLoad)) &&
    Array.isArray(p.dependsOn) &&
    p.dependsOn.length <= MAX_PENDING_CHANGE_DEPENDENCIES &&
    p.dependsOn.every(isValidEntityId)
  );
}

type OfflineUndoPayload = Extract<
  import("../commands").DomainCommand,
  { type: "review.offline_undo" }
>["payload"];

export function isOfflineUndoPayload(value: unknown): value is OfflineUndoPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const p = value as Partial<OfflineUndoPayload>;
  return (
    Object.keys(value).length === 2 &&
    isValidEntityId(p.reviewId) &&
    isValidEntityId(p.ratingOperationId)
  );
}

function isRatingDayLoad(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length <= MAX_DUE_OFFSET_DAYS &&
    entries.every(([day, load]) => isValidStudyDay(day) && Number.isSafeInteger(load) && load > 0)
  );
}

function validateUniqueCardIds(cardIds: unknown, path: string, issues: ValidationIssue[]): void {
  if (!Array.isArray(cardIds) || cardIds.length === 0) {
    issues.push({ path, message: "At least one Card ID is required." });
    return;
  }
  const seen = new Set<string>();
  for (let i = 0; i < cardIds.length; i += 1) {
    const id = cardIds[i];
    if (!isValidEntityId(id)) {
      issues.push({ path: `${path}[${i}]`, message: "Invalid Card ID." });
    } else if (seen.has(id)) {
      issues.push({ path: `${path}[${i}]`, message: `Duplicate Card ID "${id}".` });
    } else {
      seen.add(id);
    }
  }
}

function validateStudyAction(
  payload: { readonly cardId: string; readonly scope: StudyActionScope },
  issues: ValidationIssue[],
): void {
  if (!isValidEntityId(payload.cardId)) {
    issues.push({ path: "command.payload.cardId", message: "Invalid Card ID." });
  }
  if (!VALID_STUDY_ACTION_SCOPES.has(payload.scope)) {
    issues.push({ path: "command.payload.scope", message: "Scope must be card or note." });
  }
}

function validateOptionalReviewIds(
  reviewIds: unknown,
  expectedLength: number,
  path: string,
  issues: ValidationIssue[],
): void {
  if (reviewIds === undefined) {
    return;
  }
  if (!Array.isArray(reviewIds) || reviewIds.length !== expectedLength) {
    issues.push({
      path,
      message: "reviewIds length must match cardIds length.",
    });
    return;
  }
  const seen = new Set<string>();
  for (let i = 0; i < reviewIds.length; i += 1) {
    const id = reviewIds[i];
    if (!isValidEntityId(id)) {
      issues.push({ path: `${path}[${i}]`, message: "Invalid Review ID." });
    } else if (seen.has(id)) {
      issues.push({ path: `${path}[${i}]`, message: `Duplicate Review ID "${id}".` });
    } else {
      seen.add(id);
    }
  }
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
      pushPrefixedIssues(issues, "stateBefore.scheduling", schedCheck.issues);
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

export const studyCommandValidators: CommandValidatorMap<
  | "card.update_scheduling"
  | "card.batch_update_scheduling"
  | "card.set_due_date"
  | "card.reset"
  | "card.bulk_change_home_deck"
  | "card.bulk_set_state"
  | "card.bury"
  | "card.suspend"
  | "card.unbury"
  | "card.unsuspend"
  | "attempt.create"
  | "review.record"
  | "review.rate"
  | "review.offline_rate"
  | "review.offline_undo"
  | "review.undo"
> = {
  "card.update_scheduling"(payload, issues) {
    if (!isValidEntityId(payload.id)) {
      issues.push({ path: "command.payload.id", message: "Invalid Card ID." });
    }
    if (payload.deckId !== undefined && !isValidEntityId(payload.deckId)) {
      issues.push({ path: "command.payload.deckId", message: "Invalid deckId." });
    }
    const schedCheck = validateSchedulingState(payload.scheduling);
    if (!schedCheck.ok) {
      pushPrefixedIssues(issues, "command.payload.scheduling", schedCheck.issues);
    }
  },

  "card.batch_update_scheduling"(payload, issues) {
    if (!Array.isArray(payload.updates) || payload.updates.length === 0) {
      issues.push({
        path: "command.payload.updates",
        message: "At least one Card scheduling update is required.",
      });
      return;
    }
    for (let i = 0; i < payload.updates.length; i += 1) {
      const item = payload.updates[i];
      if (!item) continue;
      if (!isValidEntityId(item.id)) {
        issues.push({
          path: `command.payload.updates[${i}].id`,
          message: "Invalid Card ID.",
        });
      }
      const schedCheck = validateSchedulingState(item.scheduling);
      if (!schedCheck.ok) {
        pushPrefixedIssues(issues, `command.payload.updates[${i}].scheduling`, schedCheck.issues);
      }
    }
  },

  "card.set_due_date"(payload, issues) {
    validateUniqueCardIds(payload.cardIds, "command.payload.cardIds", issues);
    if (!isNonNegativeInt(payload.minOffsetDays) || payload.minOffsetDays > MAX_DUE_OFFSET_DAYS) {
      issues.push({
        path: "command.payload.minOffsetDays",
        message: `Must be an integer between 0 and ${MAX_DUE_OFFSET_DAYS}.`,
      });
    }
    if (!isNonNegativeInt(payload.maxOffsetDays) || payload.maxOffsetDays > MAX_DUE_OFFSET_DAYS) {
      issues.push({
        path: "command.payload.maxOffsetDays",
        message: `Must be an integer between 0 and ${MAX_DUE_OFFSET_DAYS}.`,
      });
    }
    if (
      isNonNegativeInt(payload.minOffsetDays) &&
      isNonNegativeInt(payload.maxOffsetDays) &&
      payload.minOffsetDays > payload.maxOffsetDays
    ) {
      issues.push({
        path: "command.payload.maxOffsetDays",
        message: "maxOffsetDays cannot be less than minOffsetDays.",
      });
    }
    if (typeof payload.updateInterval !== "boolean") {
      issues.push({
        path: "command.payload.updateInterval",
        message: "Must be a boolean.",
      });
    }
    validateOptionalReviewIds(
      payload.reviewIds,
      Array.isArray(payload.cardIds) ? payload.cardIds.length : 0,
      "command.payload.reviewIds",
      issues,
    );
  },

  "card.reset"(payload, issues) {
    validateUniqueCardIds(payload.cardIds, "command.payload.cardIds", issues);
    if (typeof payload.restoreNewPosition !== "boolean") {
      issues.push({
        path: "command.payload.restoreNewPosition",
        message: "Must be a boolean.",
      });
    }
    if (typeof payload.resetCounts !== "boolean") {
      issues.push({
        path: "command.payload.resetCounts",
        message: "Must be a boolean.",
      });
    }
    validateOptionalReviewIds(
      payload.reviewIds,
      Array.isArray(payload.cardIds) ? payload.cardIds.length : 0,
      "command.payload.reviewIds",
      issues,
    );
  },

  "card.bulk_change_home_deck"(payload, issues) {
    validateUniqueCardIds(payload.cardIds, "command.payload.cardIds", issues);
    if (!isValidEntityId(payload.targetDeckId)) {
      issues.push({
        path: "command.payload.targetDeckId",
        message: "Invalid targetDeckId.",
      });
    }
  },

  "card.bulk_set_state"(payload, issues) {
    validateUniqueCardIds(payload.cardIds, "command.payload.cardIds", issues);
    if (!VALID_BULK_CARD_STATE_ACTIONS.has(payload.action)) {
      issues.push({
        path: "command.payload.action",
        message: "Action must be suspend, unsuspend, bury, or unbury.",
      });
    }
  },

  "card.bury"(payload, issues) {
    validateStudyAction(payload, issues);
  },

  "card.suspend"(payload, issues) {
    validateStudyAction(payload, issues);
  },

  "card.unbury"(payload, issues) {
    validateUniqueCardIds(payload.cardIds, "command.payload.cardIds", issues);
  },

  "card.unsuspend"(payload, issues) {
    validateUniqueCardIds(payload.cardIds, "command.payload.cardIds", issues);
  },

  "attempt.create"(payload, issues) {
    const check = validateAttemptInput({
      id: payload.id,
      cardId: payload.cardId,
      seed: payload.seed,
      submittedAnswer: payload.submittedAnswer,
      gradingResult: payload.gradingResult,
      createdAt: payload.createdAt ?? 0,
    });
    if (!check.ok) {
      pushPrefixedIssues(issues, "command.payload", check.issues);
    }
  },

  "review.record"(payload, issues) {
    const revCheck = validateReviewInput({
      id: payload.id,
      cardId: payload.cardId,
      attemptId: payload.attemptId,
      reviewedAt: payload.reviewedAt,
      studyDay: payload.studyDay,
      kind: payload.kind,
      rating: payload.rating,
      durationMs: payload.durationMs,
      cardStateBefore: payload.cardStateBefore,
      scheduledDaysBefore: payload.scheduledDaysBefore,
      elapsedDays: payload.elapsedDays,
      undoneAt: null,
      stateBefore: payload.stateBefore,
    });
    if (!revCheck.ok) {
      pushPrefixedIssues(issues, "command.payload", revCheck.issues);
    }
    const nextCheck = validateSchedulingState(payload.nextScheduling);
    if (!nextCheck.ok) {
      pushPrefixedIssues(issues, "command.payload.nextScheduling", nextCheck.issues);
    }
    if (
      payload.expectedFilteredDeckId !== undefined &&
      payload.expectedFilteredDeckId !== null &&
      !isValidEntityId(payload.expectedFilteredDeckId)
    ) {
      issues.push({
        path: "command.payload.expectedFilteredDeckId",
        message: "Must be null or a valid Filtered Deck ID.",
      });
    }
    if (payload.burySiblings) {
      if (!isValidStudyDay(payload.burySiblings.untilDay)) {
        issues.push({
          path: "command.payload.burySiblings.untilDay",
          message: "Must be a valid YYYY-MM-DD StudyDay.",
        });
      }
      if (
        !Array.isArray(payload.burySiblings.cardIds) ||
        !payload.burySiblings.cardIds.every((id) => isValidEntityId(id))
      ) {
        issues.push({
          path: "command.payload.burySiblings.cardIds",
          message: "Must be an array of valid Card IDs.",
        });
      }
    }
  },

  "review.rate"(payload, issues) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      issues.push({ path: "command.payload", message: "Invalid rating." });
      return;
    }
    // The Instance schedules the rating; a client cannot name its outcome or answer time.
    for (const key of Object.keys(payload)) {
      if (!REVIEW_RATE_KEYS.has(key)) {
        issues.push({ path: `command.payload.${key}`, message: "Unknown rating field." });
      }
    }
    if (!isValidEntityId(payload.cardId)) {
      issues.push({ path: "command.payload.cardId", message: "Invalid Card ID." });
    }
    if (!VALID_REVIEW_RATINGS.has(payload.rating)) {
      issues.push({ path: "command.payload.rating", message: "Rating must be 1, 2, 3, or 4." });
    }
    if (!isFiniteNumber(payload.durationMs)) {
      issues.push({ path: "command.payload.durationMs", message: "Must be a finite number." });
    }
    if (payload.attemptId !== null && !isValidEntityId(payload.attemptId)) {
      issues.push({
        path: "command.payload.attemptId",
        message: "Must be null or a valid Attempt ID.",
      });
    }
    if (payload.filteredDeckId !== null && !isValidEntityId(payload.filteredDeckId)) {
      issues.push({
        path: "command.payload.filteredDeckId",
        message: "Must be null or a valid Filtered Deck ID.",
      });
    }
    // A Home Deck rating names the Deck it was studied in; a Filtered Deck rating names none.
    if (payload.filteredDeckId === null) {
      if (!isValidEntityId(payload.targetDeckId)) {
        issues.push({
          path: "command.payload.targetDeckId",
          message: "A Home Deck rating needs a valid target Deck ID.",
        });
      }
    } else if (isValidEntityId(payload.filteredDeckId) && payload.targetDeckId !== null) {
      issues.push({
        path: "command.payload.targetDeckId",
        message: "A Filtered Deck rating must not name a target Deck.",
      });
    }
    if (typeof payload.studyEarly !== "boolean") {
      issues.push({ path: "command.payload.studyEarly", message: "Must be a boolean." });
    }
  },

  "review.offline_rate"(payload, issues) {
    if (!isOfflineRatingPayload(payload)) {
      issues.push({ path: "command.payload", message: "Invalid offline rating." });
    }
  },

  "review.offline_undo"(payload, issues) {
    if (!isOfflineUndoPayload(payload)) {
      issues.push({ path: "command.payload", message: "Invalid offline Review Undo." });
    }
  },

  "review.undo"(payload, issues) {
    if (!isValidEntityId(payload.reviewId)) {
      issues.push({ path: "command.payload.reviewId", message: "Invalid reviewId." });
    }
    if (payload.undoneAt !== undefined && !isFiniteNumber(payload.undoneAt)) {
      issues.push({
        path: "command.payload.undoneAt",
        message: "Must be a finite UTC ms timestamp.",
      });
    }
  },
};
