import type { DomainCommand } from "../commands";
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
  isFiniteNumber,
  isNonNegativeInt,
  isValidEntityId,
  isValidStudyDay,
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

export type StudyValidationCommand = Extract<
  DomainCommand,
  {
    type:
      | "card.update_scheduling"
      | "card.batch_update_scheduling"
      | "attempt.create"
      | "review.record"
      | "review.undo";
  }
>;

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

export function validateStudyCommand(cmd: StudyValidationCommand, issues: ValidationIssue[]): void {
  switch (cmd.type) {
    case "card.update_scheduling": {
      if (!isValidEntityId(cmd.payload.id)) {
        issues.push({ path: "command.payload.id", message: "Invalid Card ID." });
      }
      if (cmd.payload.deckId !== undefined && !isValidEntityId(cmd.payload.deckId)) {
        issues.push({ path: "command.payload.deckId", message: "Invalid deckId." });
      }
      const schedCheck = validateSchedulingState(cmd.payload.scheduling);
      if (!schedCheck.ok) {
        pushPrefixedIssues(issues, "command.payload.scheduling", schedCheck.issues);
      }
      return;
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
            pushPrefixedIssues(
              issues,
              `command.payload.updates[${i}].scheduling`,
              schedCheck.issues,
            );
          }
        }
      }
      return;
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
        pushPrefixedIssues(issues, "command.payload", check.issues);
      }
      return;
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
        pushPrefixedIssues(issues, "command.payload", revCheck.issues);
      }
      const nextCheck = validateSchedulingState(cmd.payload.nextScheduling);
      if (!nextCheck.ok) {
        pushPrefixedIssues(issues, "command.payload.nextScheduling", nextCheck.issues);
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
      return;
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
      return;
    }
  }
}
