import { isValidOfflineDeckChangePayload } from "../collection-sync";
import { normalizeDeckSegment } from "../hierarchy";
import type { DeckOverrides } from "../models";
import {
  type CommandValidatorMap,
  isFiniteNumber,
  isNonNegativeInt,
  isValidEntityId,
  isValidStudyDay,
  pushPrefixedIssues,
  type ValidationIssue,
  type ValidationResult,
} from "./primitives";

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

  function validateLimits(key: "dailyLimits" | "todayDailyLimits") {
    const limits = input[key];
    if (limits == null) return;
    for (const field of ["newPerDay", "reviewsPerDay"] as const) {
      if (limits[field] != null && !isNonNegativeInt(limits[field]))
        issues.push({ path: `${key}.${field}`, message: "Must be a non-negative integer." });
    }
    if (
      (key === "todayDailyLimits" || limits.studyDay != null) &&
      !isValidStudyDay(limits.studyDay)
    )
      issues.push({ path: `${key}.studyDay`, message: "Must be a valid YYYY-MM-DD StudyDay." });
  }
  validateLimits("dailyLimits");
  validateLimits("todayDailyLimits");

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

function validateDeckIdOnly(payload: { readonly id: string }, issues: ValidationIssue[]): void {
  if (!isValidEntityId(payload.id)) {
    issues.push({ path: "command.payload.id", message: "Invalid Deck ID." });
  }
}

export const deckCommandValidators: CommandValidatorMap<
  | "deck.create"
  | "deck.rename"
  | "deck.move"
  | "deck.offline_change"
  | "deck.update"
  | "deck.apply_preset_to_subdecks"
  | "deck.unbury"
  | "deck.trash"
  | "deck.restore"
> = {
  "deck.create"(payload, issues) {
    if (!isValidEntityId(payload.id)) {
      issues.push({ path: "command.payload.id", message: "Invalid Deck ID." });
    }
    if (payload.parentDeckId !== null && !isValidEntityId(payload.parentDeckId)) {
      issues.push({ path: "command.payload.parentDeckId", message: "Invalid parentDeckId." });
    }
    if (normalizeDeckSegment(payload.name) === null) {
      issues.push({
        path: "command.payload.name",
        message: "Deck name must be non-empty and must not contain '::'.",
      });
    }
    if (!isValidEntityId(payload.presetId)) {
      issues.push({ path: "command.payload.presetId", message: "Invalid presetId." });
    }
    if (payload.overrides !== undefined) {
      const check = validateDeckOverrides(payload.overrides);
      if (!check.ok) {
        pushPrefixedIssues(issues, "command.payload.overrides", check.issues);
      }
    }
  },

  "deck.rename"(payload, issues) {
    if (!isValidEntityId(payload.id)) {
      issues.push({ path: "command.payload.id", message: "Invalid Deck ID." });
    }
    if (normalizeDeckSegment(payload.name) === null) {
      issues.push({
        path: "command.payload.name",
        message: "Deck name must be non-empty and must not contain '::'.",
      });
    }
  },

  "deck.move"(payload, issues) {
    if (!isValidEntityId(payload.id)) {
      issues.push({ path: "command.payload.id", message: "Invalid Deck ID." });
    }
    if (payload.parentDeckId !== null && !isValidEntityId(payload.parentDeckId)) {
      issues.push({ path: "command.payload.parentDeckId", message: "Invalid parentDeckId." });
    }
  },

  "deck.offline_change"(payload, issues) {
    if (!isValidOfflineDeckChangePayload(payload)) {
      issues.push({ path: "command.payload", message: "Invalid offline Deck change." });
    }
  },

  "deck.update"(payload, issues) {
    if (!isValidEntityId(payload.id)) {
      issues.push({ path: "command.payload.id", message: "Invalid Deck ID." });
    }
    if (payload.presetId !== undefined && !isValidEntityId(payload.presetId)) {
      issues.push({ path: "command.payload.presetId", message: "Invalid presetId." });
    }
    if (payload.overrides !== undefined) {
      const check = validateDeckOverrides(payload.overrides);
      if (!check.ok) {
        pushPrefixedIssues(issues, "command.payload.overrides", check.issues);
      }
    }
  },

  "deck.apply_preset_to_subdecks"(payload, issues) {
    if (!isValidEntityId(payload.id)) {
      issues.push({ path: "command.payload.id", message: "Invalid Deck ID." });
    }
    if (!isValidEntityId(payload.presetId)) {
      issues.push({ path: "command.payload.presetId", message: "Invalid presetId." });
    }
  },

  "deck.unbury": validateDeckIdOnly,
  "deck.trash": validateDeckIdOnly,
  "deck.restore": validateDeckIdOnly,
};
