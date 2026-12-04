import type { DomainCommand } from "../commands";
import { normalizeDeckSegment } from "../hierarchy";
import type { DeckOverrides } from "../models";
import {
  isFiniteNumber,
  isNonNegativeInt,
  isValidEntityId,
  isValidStudyDay,
  pushPrefixedIssues,
  type ValidationIssue,
  type ValidationResult,
} from "./primitives";

export type DeckValidationCommand = Extract<
  DomainCommand,
  {
    type:
      | "deck.create"
      | "deck.rename"
      | "deck.move"
      | "deck.update"
      | "deck.trash"
      | "deck.restore";
  }
>;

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

export function validateDeckCommand(cmd: DeckValidationCommand, issues: ValidationIssue[]): void {
  switch (cmd.type) {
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
          pushPrefixedIssues(issues, "command.payload.overrides", check.issues);
        }
      }
      return;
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
      return;
    }

    case "deck.move": {
      if (!isValidEntityId(cmd.payload.id)) {
        issues.push({ path: "command.payload.id", message: "Invalid Deck ID." });
      }
      if (cmd.payload.parentDeckId !== null && !isValidEntityId(cmd.payload.parentDeckId)) {
        issues.push({ path: "command.payload.parentDeckId", message: "Invalid parentDeckId." });
      }
      return;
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
          pushPrefixedIssues(issues, "command.payload.overrides", check.issues);
        }
      }
      return;
    }

    case "deck.trash":
    case "deck.restore": {
      if (!isValidEntityId(cmd.payload.id)) {
        issues.push({ path: "command.payload.id", message: "Invalid Deck ID." });
      }
      return;
    }
  }
}
