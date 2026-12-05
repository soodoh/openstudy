import type { DeckPresetConfig, EasyDaysWeights, RescheduleMode } from "@openstudy/domain";

const VALID_WEIGHT_COUNTS = new Set([17, 19, 21]);
const EPSILON = 1e-6;

export const WEEKDAY_ORDER: readonly {
  readonly key: keyof EasyDaysWeights;
  readonly label: string;
  readonly shortLabel: string;
}[] = [
  { key: "sun", label: "Sunday", shortLabel: "Sun" },
  { key: "mon", label: "Monday", shortLabel: "Mon" },
  { key: "tue", label: "Tuesday", shortLabel: "Tue" },
  { key: "wed", label: "Wednesday", shortLabel: "Wed" },
  { key: "thu", label: "Thursday", shortLabel: "Thu" },
  { key: "fri", label: "Friday", shortLabel: "Fri" },
  { key: "sat", label: "Saturday", shortLabel: "Sat" },
];

export type EasyDayMode = "normal" | "reduced" | "minimum" | "custom";

export function parseFsrsWeightsInput(
  raw: string,
):
  | { readonly ok: true; readonly weights: number[] }
  | { readonly ok: false; readonly error: string } {
  const tokens = raw
    .trim()
    .split(/[\s,]+/)
    .filter((token) => token.length > 0);

  if (!VALID_WEIGHT_COUNTS.has(tokens.length)) {
    return {
      ok: false,
      error: `Expected 17, 19, or 21 FSRS weights (found ${tokens.length}).`,
    };
  }

  const weights: number[] = [];
  for (const token of tokens) {
    const value = Number(token);
    if (!Number.isFinite(value) || value < 0) {
      return {
        ok: false,
        error: `Invalid FSRS weight "${token}". All weights must be non-negative finite numbers.`,
      };
    }
    weights.push(value);
  }

  return { ok: true, weights };
}

export function formatFsrsWeightsInput(weights: readonly number[]): string {
  return weights.join(", ");
}

export function parseStepsMinutesInput(
  raw: string,
):
  | { readonly ok: true; readonly steps: number[] }
  | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: true, steps: [] };
  }

  const tokens = trimmed.split(/[\s,]+/).filter((token) => token.length > 0);
  const steps: number[] = [];
  for (const token of tokens) {
    const match = /^([+-]?\d+(?:\.\d+)?)([mhd])?$/i.exec(token);
    if (!match) {
      return {
        ok: false,
        error: `Invalid step "${token}". Use positive minutes (e.g. "1, 10" or "1m 10m 1h").`,
      };
    }
    const rawNum = Number(match[1]);
    const unit = (match[2] ?? "m").toLowerCase();
    const multiplier = unit === "d" ? 1440 : unit === "h" ? 60 : 1;
    const minutes = rawNum * multiplier;
    if (!Number.isFinite(minutes) || minutes <= 0) {
      return {
        ok: false,
        error: `Step "${token}" must be greater than zero.`,
      };
    }
    steps.push(minutes);
  }

  return { ok: true, steps };
}

export function formatStepsMinutesInput(steps: readonly number[]): string {
  return steps.join(", ");
}

export function classifyEasyDayWeight(weight: number): EasyDayMode {
  if (Math.abs(weight - 1) <= EPSILON) {
    return "normal";
  }
  if (Math.abs(weight - 0.5) <= EPSILON) {
    return "reduced";
  }
  if (Math.abs(weight) <= EPSILON) {
    return "minimum";
  }
  return "custom";
}

export function weightFromEasyDayMode(mode: EasyDayMode, customPercent = 75): number {
  switch (mode) {
    case "normal":
      return 1;
    case "reduced":
      return 0.5;
    case "minimum":
      return 0;
    case "custom": {
      const clamped = Math.min(
        100,
        Math.max(0, Number.isFinite(customPercent) ? customPercent : 0),
      );
      return Number((clamped / 100).toFixed(4));
    }
  }
}

export function didFsrsWeightsChange(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) {
    return true;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (Math.abs((a[i] ?? 0) - (b[i] ?? 0)) > EPSILON) {
      return true;
    }
  }
  return false;
}

export function didEasyDaysChange(a: EasyDaysWeights, b: EasyDaysWeights): boolean {
  for (const day of WEEKDAY_ORDER) {
    if (Math.abs(a[day.key] - b[day.key]) > EPSILON) {
      return true;
    }
  }
  return false;
}

export function didSchedulingParametersChange(
  previous: DeckPresetConfig,
  next: DeckPresetConfig,
): boolean {
  if (didFsrsWeightsChange(previous.fsrsWeights, next.fsrsWeights)) {
    return true;
  }
  if (Math.abs(previous.desiredRetention - next.desiredRetention) > EPSILON) {
    return true;
  }
  if (previous.maximumInterval !== next.maximumInterval) {
    return true;
  }
  if (previous.enableShortTerm !== next.enableShortTerm) {
    return true;
  }
  if (didEasyDaysChange(previous.easyDays, next.easyDays)) {
    return true;
  }
  return false;
}

export function getRecommendedRescheduleMode(
  previous: DeckPresetConfig,
  next: DeckPresetConfig,
): RescheduleMode {
  return didFsrsWeightsChange(previous.fsrsWeights, next.fsrsWeights)
    ? "replay_history"
    : "memory_state";
}

export const COMMON_IANA_TIMEZONES: readonly string[] = [
  "UTC",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/Toronto",
  "America/Sao_Paulo",
  "Europe/London",
  "Europe/Paris",
  "Europe/Berlin",
  "Europe/Madrid",
  "Europe/Rome",
  "Asia/Dubai",
  "Asia/Kolkata",
  "Asia/Singapore",
  "Asia/Shanghai",
  "Asia/Tokyo",
  "Asia/Seoul",
  "Australia/Sydney",
  "Pacific/Auckland",
];

export function getSupportedTimezoneOptions(): readonly string[] {
  const intlWithValues = Intl as typeof Intl & {
    supportedValuesOf?: (key: string) => string[];
  };
  if (typeof intlWithValues.supportedValuesOf === "function") {
    try {
      const supported = intlWithValues.supportedValuesOf("timeZone");
      if (Array.isArray(supported) && supported.length > 0) {
        return supported.includes("UTC") ? supported : ["UTC", ...supported];
      }
    } catch {
      // Fall through to curated list
    }
  }
  return COMMON_IANA_TIMEZONES;
}
