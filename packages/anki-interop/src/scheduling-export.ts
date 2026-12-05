import type { DeckPresetConfig, SchedulingState } from "@openstudy/domain";
import { diffStudyDays, getStudyDay, normalizeFsrsWeights } from "@openstudy/scheduler";
import type { ExportFinding } from "./media-export";
import type { AnkiCard, AnkiCardQueue, AnkiCardType } from "./types";

// A stable epoch leaves ample room for overdue Cards without translating due timing into New positions.
const EPOCH_DAY = "1970-01-01";
const EPOCH_SECS = 1;
const MAX_I32 = 2_147_483_647;
const TIMESTAMP_THRESHOLD = 1_000_000_000;

export function createAnkiExportClock(now: number, timezone: string, rollover: number) {
  const offset = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    timeZoneName: "longOffset",
  })
    .formatToParts(now)
    .find(({ type }) => type === "timeZoneName")?.value;
  const match = /^GMT([+-])(\d{2}):(\d{2})$/.exec(offset ?? "");
  const localOffset = match
    ? (match[1] === "+" ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3]))
    : 0;
  const studyDay = getStudyDay(now, { timezone, dayRolloverHour: rollover });
  const studyDayIndex = diffStudyDays(EPOCH_DAY, studyDay);
  return {
    creationTimestampSecs: EPOCH_SECS,
    studyDay,
    studyDayIndex,
    now,
    config: { rollover, localOffset, creationOffset: 0, lastUnburied: studyDayIndex },
  };
}

export type AnkiExportClock = ReturnType<typeof createAnkiExportClock>;
export type AnkiExportCardSchedule = Pick<
  AnkiCard,
  "cardType" | "queue" | "interval" | "factor" | "reps" | "lapses" | "left" | "data"
>;

const CARD_TYPE: Record<SchedulingState["state"], AnkiCardType> = {
  new: 0,
  learning: 1,
  review: 2,
  relearning: 3,
};

function count(value: number, max: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= max;
}

export function encodeAnkiCardSchedule(
  state: SchedulingState,
  clock: AnkiExportClock,
  preset: DeckPresetConfig,
  retention: number,
  finding: ExportFinding,
): { due: number; schedule: AnkiExportCardSchedule } | null {
  const cardType = CARD_TYPE[state.state];
  const learning = cardType === 1 || cardType === 3;
  const activeBurial = state.buriedUntilDay !== null && state.buriedUntilDay >= clock.studyDay;
  let queue: AnkiCardQueue;
  let due: number;
  if (cardType === 0) {
    due = state.newPosition;
    queue = 0;
  } else if (state.dueDay !== null && state.dueAt === null) {
    due = diffStudyDays(EPOCH_DAY, state.dueDay);
    queue = learning ? 3 : 2;
  } else if (learning && state.dueAt !== null && state.dueDay === null) {
    due = Math.ceil(state.dueAt / 1_000);
    if (due <= TIMESTAMP_THRESHOLD) return null;
    queue = 1;
  } else return null;
  if (
    !count(due, queue === 3 ? TIMESTAMP_THRESHOLD : MAX_I32 - Number(queue === 0)) ||
    !count(state.reps, MAX_I32) ||
    !count(state.lapses, MAX_I32) ||
    !count(state.scheduledDays ?? 0, MAX_I32)
  )
    return null;

  if (activeBurial && (state.suspended || state.buriedUntilDay !== clock.studyDay))
    finding(
      "degradation",
      "Anki cannot retain a Burial alongside suspension or beyond the current Study Day.",
    );
  if (state.suspended) queue = -1;
  else if (activeBurial) queue = state.buryKind === "sibling" ? -2 : -3;

  let left = 0;
  if (learning && state.stepIndex !== null) {
    const steps = cardType === 1 ? preset.learningStepsMinutes : preset.relearningStepsMinutes;
    const remaining = steps.length - state.stepIndex;
    if (remaining > 0 && remaining < 1000) left = remaining;
    else
      finding(
        "degradation",
        "Card learning-step progress incompatible with its Deck Preset was omitted.",
      );
  }

  const { stability, difficulty, lastReviewAt } = state;
  const hasMemory = stability !== null || difficulty !== null;
  const anchor =
    lastReviewAt !== null && lastReviewAt >= 1_000 && lastReviewAt <= clock.now
      ? Math.floor(lastReviewAt / 1_000)
      : null;
  const validMemory =
    cardType !== 0 &&
    anchor !== null &&
    stability !== null &&
    stability >= 0.001 &&
    stability <= 36_500 &&
    difficulty !== null &&
    difficulty >= 1 &&
    difficulty <= 10;
  if (hasMemory && !validMemory)
    finding(
      "degradation",
      "FSRS memory without valid parameters and a Review timestamp was omitted.",
    );
  return {
    due,
    schedule: {
      cardType,
      queue,
      interval: state.scheduledDays ?? 0,
      factor: 0,
      reps: state.reps,
      lapses: state.lapses,
      left,
      data:
        cardType === 0
          ? null
          : {
              originalPosition: count(state.newPosition, MAX_I32 - 1) ? state.newPosition : null,
              fsrsStability: validMemory ? stability : null,
              fsrsDifficulty: validMemory ? difficulty : null,
              fsrsDesiredRetention: validMemory ? retention : null,
              decay: validMemory ? (normalizeFsrsWeights(preset)[20] ?? null) : null,
              lastReviewTimeSecs: anchor,
              customData: null,
            },
    },
  };
}
