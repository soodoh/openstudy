import type { StudyDay } from "@openstudy/domain";
import {
  addStudyDays,
  diffStudyDays,
  getStudyDay,
  getStudyDayStartAt,
  type StudyDayContext,
} from "@openstudy/scheduler";
import type { AnkiCollectionInfo } from "./types";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const MAX_OFFSET_MINUTES = 23 * 60;

export interface AnkiSourceStudyDay {
  readonly index: number;
  readonly endsAt: number;
}

/** Only use source clock evidence: a receiving timezone cannot prove Anki's transient state. */
export function verifyAnkiSourceStudyDay(
  collection: AnkiCollectionInfo,
  now: number,
): AnkiSourceStudyDay | null {
  const { sourceSchedulerVersion, rawConfig, rolloverHour, creationOffsetMinutes } = collection;
  const creation = collection.creationTimestampSecs * 1000;
  if (
    !Number.isSafeInteger(creation) ||
    creation <= 0 ||
    !Number.isSafeInteger(now) ||
    now < creation ||
    creation >= 253_402_300_800_000
  )
    return null;
  if (sourceSchedulerVersion === 1) {
    if (
      !Object.hasOwn(rawConfig, "schedVer") &&
      (collection.schemaVersion !== 11 ||
        Object.hasOwn(rawConfig, "rollover") ||
        Object.hasOwn(rawConfig, "creationOffset"))
    )
      return null;
    const index = Math.floor((now - creation) / DAY_MS);
    return { index, endsAt: creation + (index + 1) * DAY_MS };
  }
  const offset = rawConfig.localOffset;
  if (
    sourceSchedulerVersion !== 2 ||
    rolloverHour === null ||
    typeof offset !== "number" ||
    !Number.isInteger(offset) ||
    Math.abs(offset) > MAX_OFFSET_MINUTES ||
    (Object.hasOwn(rawConfig, "creationOffset") && creationOffsetMinutes === null) ||
    (creationOffsetMinutes !== null && Math.abs(creationOffsetMinutes) > MAX_OFFSET_MINUTES)
  )
    return null;

  // Anki stores offsets as minutes west. With no creation offset, V2 uses today's offset at creation, too.
  const epochDay = Math.floor((creation - (creationOffsetMinutes ?? offset) * MINUTE_MS) / DAY_MS);
  const currentDay = Math.floor((now - offset * MINUTE_MS - rolloverHour * HOUR_MS) / DAY_MS);
  const elapsed = currentDay - epochDay;
  // Legacy V2 truncates a partial negative day at the epoch instead of flooring it.
  if (elapsed < 0 && creationOffsetMinutes === null) {
    const beforeEpoch = now - (epochDay * DAY_MS + offset * MINUTE_MS + rolloverHour * HOUR_MS);
    if (beforeEpoch <= -DAY_MS) return null;
  }
  const index = Math.max(0, elapsed);
  const endsAt = (currentDay + 1) * DAY_MS + offset * MINUTE_MS + rolloverHour * HOUR_MS;
  return { index, endsAt };
}

export interface AnkiScheduleContext {
  readonly collection: AnkiCollectionInfo;
  readonly now: number;
  readonly receiving: StudyDayContext;
}

function validOffset(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    Math.abs(value) <= MAX_OFFSET_MINUTES
    ? value
    : null;
}

function fixedDay(timestamp: number, minutesWest: number, rolloverHour = 0): StudyDay {
  return new Date(timestamp - minutesWest * MINUTE_MS - rolloverHour * HOUR_MS)
    .toISOString()
    .slice(0, 10);
}

/** Calendar labels for new Reviews, independent of the due/FSRS clock. */
export function resolveAnkiReviewStudyDay({ collection, now, receiving }: AnkiScheduleContext) {
  const offset = validOffset(collection.rawConfig.localOffset);
  const hasCalendarEvidence = collection.rolloverHour !== null || offset !== null;
  const explicitV1 =
    collection.sourceSchedulerVersion === 1 && Object.hasOwn(collection.rawConfig, "schedVer");
  if (collection.sourceSchedulerVersion === 2 || (!explicitV1 && hasCalendarEvidence)) {
    const hour = collection.rolloverHour ?? receiving.dayRolloverHour;
    const context = { ...receiving, dayRolloverHour: hour };
    return (timestamp: number) =>
      offset === null ? getStudyDay(timestamp, context) : fixedDay(timestamp, offset, hour);
  }
  if (collection.sourceSchedulerVersion === 1 && verifyAnkiSourceStudyDay(collection, now)) {
    // V1 counts 24-hour days from creation; the creation date labels day zero.
    const creation = collection.creationTimestampSecs * 1000;
    const creationOffset = validOffset(collection.creationOffsetMinutes) ?? offset;
    const firstDay =
      creationOffset === null
        ? getStudyDay(creation, { ...receiving, dayRolloverHour: 0 })
        : fixedDay(creation, creationOffset);
    return (timestamp: number) =>
      addStudyDays(firstDay, Math.floor((timestamp - creation) / DAY_MS));
  }
  return (timestamp: number) => getStudyDay(timestamp, receiving);
}

export function resolveAnkiScheduleClock({ collection, now, receiving }: AnkiScheduleContext) {
  const verified = verifyAnkiSourceStudyDay(collection, now);
  if (verified) {
    return {
      ...verified,
      fallback: false,
      // Anki's FSRS elapsed-day calculation converts Review IDs to seconds first.
      daysAgo: (timestamp: number) =>
        Math.max(0, Math.floor((verified.endsAt - Math.floor(timestamp / 1000) * 1000) / DAY_MS)),
    };
  }
  const creation = collection.creationTimestampSecs * 1000;
  if (
    collection.sourceSchedulerVersion !== 2 ||
    !Number.isSafeInteger(creation) ||
    creation <= 0 ||
    creation > now ||
    (Object.hasOwn(collection.rawConfig, "creationOffset") &&
      collection.creationOffsetMinutes === null) ||
    (Object.hasOwn(collection.rawConfig, "rollover") && collection.rolloverHour === null)
  )
    return null;

  // If the package omits a source offset, use the receiving IANA zone (including its DST);
  // if it omits rollover, use the receiving User's rollover. Retain source creation offset if known.
  const hour = collection.rolloverHour ?? receiving.dayRolloverHour;
  const offset = validOffset(collection.rawConfig.localOffset);
  const sourceContext = { ...receiving, dayRolloverHour: hour };
  const dayAt = (timestamp: number) =>
    offset === null ? getStudyDay(timestamp, sourceContext) : fixedDay(timestamp, offset, hour);
  const today = dayAt(now);
  const epochOffset = collection.creationOffsetMinutes ?? offset;
  const epoch =
    epochOffset === null
      ? getStudyDay(creation, { ...receiving, dayRolloverHour: 0 })
      : fixedDay(creation, epochOffset);
  const tomorrow = addStudyDays(today, 1);
  return {
    index: Math.max(0, diffStudyDays(epoch, today)),
    endsAt:
      offset === null
        ? getStudyDayStartAt(tomorrow, sourceContext)
        : Date.parse(tomorrow) + offset * MINUTE_MS + hour * HOUR_MS,
    fallback: true,
    daysAgo: (timestamp: number) => Math.max(0, diffStudyDays(dayAt(timestamp), today)),
  };
}
