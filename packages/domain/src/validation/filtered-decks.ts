import { FILTERED_DECK_SORT_ORDERS } from "../defaults";
import type { FilteredDeckCramDelays, FilteredDeckFilter } from "../models";
import { parseSearchQuery } from "../search";
import {
  type CommandValidatorMap,
  isFiniteNumber,
  isNonNegativeInt,
  isValidEntityId,
  pushPrefixedIssues,
  type ValidationIssue,
  type ValidationResult,
} from "./primitives";

const SORT_ORDER_SET = new Set<string>(FILTERED_DECK_SORT_ORDERS);
const MAX_FILTERED_DECK_NAME_LENGTH = 160;
const MAX_FILTERED_DECK_LIMIT = 9999;
const MAX_CRAM_DELAY_MINUTES = 1440;

export function validateFilteredDeckFilter(
  input: FilteredDeckFilter,
): ValidationResult<FilteredDeckFilter> {
  const issues: ValidationIssue[] = [];

  if (!input || typeof input !== "object") {
    return { ok: false, issues: [{ path: "", message: "Filter must be an object." }] };
  }

  if (typeof input.search !== "string") {
    issues.push({ path: "search", message: "Search query must be a string." });
  } else {
    const parsed = parseSearchQuery(input.search);
    if (parsed.diagnostics.length > 0) {
      issues.push({
        path: "search",
        message: parsed.diagnostics[0]?.message ?? "Invalid search query.",
      });
    }
  }

  if (!isNonNegativeInt(input.limit) || input.limit < 1 || input.limit > MAX_FILTERED_DECK_LIMIT) {
    issues.push({
      path: "limit",
      message: `Limit must be a positive integer between 1 and ${MAX_FILTERED_DECK_LIMIT}.`,
    });
  }

  if (typeof input.order !== "string" || !SORT_ORDER_SET.has(input.order)) {
    issues.push({ path: "order", message: "Unsupported Filtered Deck sort order." });
  }

  return issues.length === 0 ? { ok: true, value: input } : { ok: false, issues };
}

export function validateFilteredDeckFilters(
  filters: readonly FilteredDeckFilter[],
): ValidationResult<readonly FilteredDeckFilter[]> {
  const issues: ValidationIssue[] = [];
  if (!Array.isArray(filters) || filters.length < 1 || filters.length > 2) {
    issues.push({
      path: "",
      message: "Filtered Deck must define 1 or 2 search filters.",
    });
    return { ok: false, issues };
  }

  for (let i = 0; i < filters.length; i += 1) {
    const filter = filters[i];
    if (!filter) {
      issues.push({ path: `[${i}]`, message: "Filter is required." });
      continue;
    }
    const check = validateFilteredDeckFilter(filter);
    if (!check.ok) {
      pushPrefixedIssues(issues, `[${i}]`, check.issues);
    }
  }

  return issues.length === 0 ? { ok: true, value: filters } : { ok: false, issues };
}

export function validateFilteredDeckCramDelays(
  input: FilteredDeckCramDelays,
): ValidationResult<FilteredDeckCramDelays> {
  const issues: ValidationIssue[] = [];
  if (!input || typeof input !== "object") {
    return { ok: false, issues: [{ path: "", message: "Cram repeat delays must be an object." }] };
  }

  const checkDelay = (field: keyof FilteredDeckCramDelays, value: unknown) => {
    if (!isFiniteNumber(value) || value <= 0 || value > MAX_CRAM_DELAY_MINUTES) {
      issues.push({
        path: field,
        message: `Must be a positive number of minutes (<= ${MAX_CRAM_DELAY_MINUTES}).`,
      });
    }
  };

  checkDelay("againMinutes", input.againMinutes);
  checkDelay("hardMinutes", input.hardMinutes);
  checkDelay("goodMinutes", input.goodMinutes);

  return issues.length === 0 ? { ok: true, value: input } : { ok: false, issues };
}

function validateFilteredDeckName(name: unknown, path: string, issues: ValidationIssue[]): void {
  if (
    typeof name !== "string" ||
    name.trim().length === 0 ||
    name.trim().length > MAX_FILTERED_DECK_NAME_LENGTH
  ) {
    issues.push({
      path,
      message: `Filtered Deck name must be 1..${MAX_FILTERED_DECK_NAME_LENGTH} characters.`,
    });
  }
}

function validateFilteredDeckIdOnly(
  payload: { readonly id: string },
  issues: ValidationIssue[],
): void {
  if (!isValidEntityId(payload.id)) {
    issues.push({ path: "command.payload.id", message: "Invalid Filtered Deck ID." });
  }
}

export const filteredDeckCommandValidators: CommandValidatorMap<
  | "filtered_deck.create"
  | "filtered_deck.update"
  | "filtered_deck.build"
  | "filtered_deck.empty"
  | "filtered_deck.delete"
> = {
  "filtered_deck.create"(payload, issues) {
    if (!isValidEntityId(payload.id)) {
      issues.push({ path: "command.payload.id", message: "Invalid Filtered Deck ID." });
    }
    validateFilteredDeckName(payload.name, "command.payload.name", issues);

    const filtersCheck = validateFilteredDeckFilters(payload.filters);
    if (!filtersCheck.ok) {
      pushPrefixedIssues(issues, "command.payload.filters", filtersCheck.issues);
    }

    if (typeof payload.reschedule !== "boolean") {
      issues.push({ path: "command.payload.reschedule", message: "Must be a boolean." });
    }

    if (payload.cramDelays !== undefined) {
      const delaysCheck = validateFilteredDeckCramDelays(payload.cramDelays);
      if (!delaysCheck.ok) {
        pushPrefixedIssues(issues, "command.payload.cramDelays", delaysCheck.issues);
      }
    }

    if (payload.buildNow !== undefined && typeof payload.buildNow !== "boolean") {
      issues.push({ path: "command.payload.buildNow", message: "Must be a boolean." });
    }
  },

  "filtered_deck.update"(payload, issues) {
    if (!isValidEntityId(payload.id)) {
      issues.push({ path: "command.payload.id", message: "Invalid Filtered Deck ID." });
    }
    if (
      payload.name === undefined &&
      payload.filters === undefined &&
      payload.reschedule === undefined &&
      payload.cramDelays === undefined &&
      payload.rebuildNow === undefined
    ) {
      issues.push({
        path: "command.payload",
        message: "At least one Filtered Deck property must be provided.",
      });
      return;
    }
    if (payload.name !== undefined) {
      validateFilteredDeckName(payload.name, "command.payload.name", issues);
    }
    if (payload.filters !== undefined) {
      const filtersCheck = validateFilteredDeckFilters(payload.filters);
      if (!filtersCheck.ok) {
        pushPrefixedIssues(issues, "command.payload.filters", filtersCheck.issues);
      }
    }
    if (payload.reschedule !== undefined && typeof payload.reschedule !== "boolean") {
      issues.push({ path: "command.payload.reschedule", message: "Must be a boolean." });
    }
    if (payload.cramDelays !== undefined) {
      const delaysCheck = validateFilteredDeckCramDelays(payload.cramDelays);
      if (!delaysCheck.ok) {
        pushPrefixedIssues(issues, "command.payload.cramDelays", delaysCheck.issues);
      }
    }
    if (payload.rebuildNow !== undefined && typeof payload.rebuildNow !== "boolean") {
      issues.push({ path: "command.payload.rebuildNow", message: "Must be a boolean." });
    }
  },

  "filtered_deck.build": validateFilteredDeckIdOnly,
  "filtered_deck.empty": validateFilteredDeckIdOnly,
  "filtered_deck.delete": validateFilteredDeckIdOnly,
};
