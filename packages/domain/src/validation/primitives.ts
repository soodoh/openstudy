import type { DomainCommand } from "../commands";
import type { StudyDay } from "../models";

export interface ValidationIssue {
  readonly path: string;
  readonly message: string;
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly issues: readonly ValidationIssue[] };

export type CommandPayloadValidator<K extends DomainCommand["type"]> = (
  payload: Extract<DomainCommand, { type: K }>["payload"],
  issues: ValidationIssue[],
) => void;

export type CommandValidatorMap<K extends DomainCommand["type"] = DomainCommand["type"]> = {
  readonly [T in K]: CommandPayloadValidator<T>;
};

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

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

export function pushPrefixedIssues(
  target: ValidationIssue[],
  prefix: string,
  nested: readonly ValidationIssue[],
): void {
  for (const issue of nested) {
    target.push({ path: `${prefix}.${issue.path}`, message: issue.message });
  }
}

export function isNoteFieldValues(value: unknown): value is Readonly<Record<string, string>> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((field) => typeof field === "string")
  );
}

/**
 * The most Pending Changes one change's `dependsOn` may name. It is part of the upload format, not
 * the device's queue limit (`MAX_PENDING_CHANGES`): every Instance so far answers `400` to a longer
 * list, which holds the change in Sync Hub, so the device refuses to save one instead.
 */
export const MAX_PENDING_CHANGE_DEPENDENCIES = 50;

/** At most `max` distinct entity IDs, such as a Pending Change's `dependsOn`. */
export function isUniqueIdList(value: unknown, max: number): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length <= max &&
    value.every(isValidEntityId) &&
    new Set(value).size === value.length
  );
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
