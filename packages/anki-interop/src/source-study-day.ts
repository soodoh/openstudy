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
    now < creation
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
  if (elapsed < 0 && creationOffsetMinutes === null) return null;
  const index = Math.max(0, elapsed);
  const endsAt = (currentDay + 1) * DAY_MS + offset * MINUTE_MS + rolloverHour * HOUR_MS;
  return { index, endsAt };
}
