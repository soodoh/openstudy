import {
  type CollectionPreferences,
  type EasyDaysWeights,
  isValidIanaTimezone,
  type StudyDay,
} from "@openstudy/domain";

export type StudyDayContext = Pick<CollectionPreferences, "timezone" | "dayRolloverHour">;
export type WeekdayKey = keyof EasyDaysWeights;

export type AutomaticTimezoneDecision =
  | { readonly status: "invalid" }
  | { readonly status: "unchanged" }
  | { readonly status: "apply"; readonly timezone: string }
  | { readonly status: "wait"; readonly timezone: string };

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;
const STUDY_DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const WEEKDAY_KEYS: readonly WeekdayKey[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getDateTimeFormatter(timezone: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
    });
    formatterCache.set(timezone, formatter);
  }
  return formatter;
}

function padTwo(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

function padFour(value: number): string {
  return String(value).padStart(4, "0");
}

function formatUtcDate(year: number, month: number, day: number): StudyDay {
  return `${padFour(year)}-${padTwo(month)}-${padTwo(day)}`;
}

function parseStudyDayParts(studyDay: StudyDay): {
  readonly year: number;
  readonly month: number;
  readonly day: number;
} {
  const match = STUDY_DAY_PATTERN.exec(studyDay);
  if (!match) {
    throw new RangeError(`Invalid StudyDay "${studyDay}". Expected YYYY-MM-DD.`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new RangeError(`Invalid calendar StudyDay "${studyDay}".`);
  }
  return { year, month, day };
}

function getLocalCalendarParts(
  utcMs: number,
  timezone: string,
): {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
} {
  if (!Number.isFinite(utcMs)) {
    throw new RangeError(`Invalid UTC timestamp "${utcMs}".`);
  }
  const parts = getDateTimeFormatter(timezone).formatToParts(new Date(utcMs));
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  for (const part of parts) {
    switch (part.type) {
      case "year":
        year = Number(part.value);
        break;
      case "month":
        month = Number(part.value);
        break;
      case "day":
        day = Number(part.value);
        break;
      case "hour":
        hour = Number(part.value);
        break;
    }
  }
  if (hour === 24) {
    hour = 0;
  }
  return { year, month, day, hour };
}

/**
 * Computes the calendar Study Day (`YYYY-MM-DD`) for an explicit UTC millisecond timestamp
 * under the User's IANA timezone and `dayRolloverHour` (ADR-0006).
 */
export function getStudyDay(utcMs: number, context: StudyDayContext): StudyDay {
  if (
    !Number.isInteger(context.dayRolloverHour) ||
    context.dayRolloverHour < 0 ||
    context.dayRolloverHour > 23
  ) {
    throw new RangeError(`Invalid dayRolloverHour "${context.dayRolloverHour}". Expected 0..23.`);
  }
  const { year, month, day, hour } = getLocalCalendarParts(utcMs, context.timezone);
  const calendarDay = formatUtcDate(year, month, day);
  if (hour < context.dayRolloverHour) {
    return addStudyDays(calendarDay, -1);
  }
  return calendarDay;
}

/**
 * Adds a signed integer number of calendar days to a Study Day.
 */
export function addStudyDays(studyDay: StudyDay, deltaDays: number): StudyDay {
  if (!Number.isInteger(deltaDays)) {
    throw new RangeError(`deltaDays must be an integer, received ${deltaDays}.`);
  }
  const { year, month, day } = parseStudyDayParts(studyDay);
  const shifted = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return formatUtcDate(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate());
}

/**
 * Returns the exact signed calendar day difference (`toDay - fromDay`).
 */
export function diffStudyDays(fromDay: StudyDay, toDay: StudyDay): number {
  const from = parseStudyDayParts(fromDay);
  const to = parseStudyDayParts(toDay);
  const fromUtc = Date.UTC(from.year, from.month - 1, from.day);
  const toUtc = Date.UTC(to.year, to.month - 1, to.day);
  return Math.round((toUtc - fromUtc) / MS_PER_DAY);
}

/**
 * Lexicographically compares two canonical `YYYY-MM-DD` Study Days.
 */
export function compareStudyDays(a: StudyDay, b: StudyDay): -1 | 0 | 1 {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Returns the weekday key (`"sun"`..`"sat"`) of a calendar Study Day.
 */
export function getStudyDayWeekday(studyDay: StudyDay): WeekdayKey {
  const { year, month, day } = parseStudyDayParts(studyDay);
  const weekdayIndex = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return WEEKDAY_KEYS[weekdayIndex] ?? "sun";
}

/**
 * Returns the exact UTC millisecond timestamp at which `studyDay` begins in `context.timezone`
 * (the first instant where `getStudyDay(ms, context) >= studyDay`), cleanly handling DST gaps and folds.
 */
export function getStudyDayStartAt(studyDay: StudyDay, context: StudyDayContext): number {
  const { year, month, day } = parseStudyDayParts(studyDay);
  const anchorUtc = Date.UTC(year, month - 1, day, context.dayRolloverHour, 0, 0, 0);
  let low = anchorUtc - 18 * MS_PER_HOUR;
  let high = anchorUtc + 18 * MS_PER_HOUR;

  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (compareStudyDays(getStudyDay(mid, context), studyDay) < 0) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
}

/**
 * Decides whether Automatic time zone following can switch from `current` to `deviceTimezone` at
 * `now` without moving the Study Day backwards (ADR-0015).
 */
export function decideAutomaticTimezoneChange(
  now: number,
  current: StudyDayContext,
  deviceTimezone: string | null | undefined,
): AutomaticTimezoneDecision {
  const candidate = typeof deviceTimezone === "string" ? deviceTimezone.trim() : "";
  if (!candidate || !isValidIanaTimezone(candidate)) {
    return { status: "invalid" };
  }
  if (candidate === current.timezone) {
    return { status: "unchanged" };
  }
  const currentStudyDay = getStudyDay(now, current);
  const nextContext: StudyDayContext = {
    timezone: candidate,
    dayRolloverHour: current.dayRolloverHour,
  };
  const nextStudyDay = getStudyDay(now, nextContext);
  if (compareStudyDays(nextStudyDay, currentStudyDay) < 0) {
    return { status: "wait", timezone: candidate };
  }
  return { status: "apply", timezone: candidate };
}
