export const MAX_MANUAL_DUE_OFFSET_DAYS = 36_500;

export interface SetDueDateSpec {
  readonly minOffsetDays: number;
  readonly maxOffsetDays: number;
  readonly updateInterval: boolean;
}

export type ParseSetDueDateSpecResult =
  | { readonly ok: true; readonly value: SetDueDateSpec }
  | { readonly ok: false; readonly error: string };

/**
 * Parses an Anki-aligned `Set Due Date` specification (`N`, `min-max`, optional trailing `!`).
 * Examples: `"0"` (today), `"5"` (+5 Study Days), `"3-7"` (deterministic spread), `"5!"` (align interval/stability).
 */
export function parseSetDueDateSpec(raw: string): ParseSetDueDateSpecResult {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      error: "Enter a Study Day offset (e.g. 0, 5, 3-7, or 5!).",
    };
  }

  const updateInterval = trimmed.endsWith("!");
  const body = (updateInterval ? trimmed.slice(0, -1) : trimmed).trim();
  if (body.length === 0 || body.includes("!")) {
    return {
      ok: false,
      error: 'Use N or min-max with at most one trailing "!" (e.g. 5, 3-7, or 3-7!).',
    };
  }

  const singleMatch = /^(\d+)$/.exec(body);
  if (singleMatch) {
    const offset = Number(singleMatch[1]);
    if (!Number.isSafeInteger(offset) || offset > MAX_MANUAL_DUE_OFFSET_DAYS) {
      return {
        ok: false,
        error: `Offset must be an integer between 0 and ${MAX_MANUAL_DUE_OFFSET_DAYS}.`,
      };
    }
    return {
      ok: true,
      value: { minOffsetDays: offset, maxOffsetDays: offset, updateInterval },
    };
  }

  const rangeMatch = /^(\d+)\s*-\s*(\d+)$/.exec(body);
  if (!rangeMatch) {
    return {
      ok: false,
      error: 'Enter a non-negative integer N or range min-max (optional trailing "!").',
    };
  }

  const minOffsetDays = Number(rangeMatch[1]);
  const maxOffsetDays = Number(rangeMatch[2]);
  if (
    !Number.isSafeInteger(minOffsetDays) ||
    !Number.isSafeInteger(maxOffsetDays) ||
    maxOffsetDays > MAX_MANUAL_DUE_OFFSET_DAYS
  ) {
    return {
      ok: false,
      error: `Offsets must be integers between 0 and ${MAX_MANUAL_DUE_OFFSET_DAYS}.`,
    };
  }
  if (minOffsetDays > maxOffsetDays) {
    return {
      ok: false,
      error: "Minimum offset cannot exceed maximum offset.",
    };
  }

  return {
    ok: true,
    value: { minOffsetDays, maxOffsetDays, updateInterval },
  };
}
