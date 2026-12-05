import type { DeckPresetConfig, SchedulingState } from "@openstudy/domain";
import {
  addStudyDays,
  createFsrsModel,
  getStudyDay,
  normalizeFsrsWeights,
} from "@openstudy/scheduler";
import { ankiFloat } from "./deck-preset-import";
import { ankiRating, isAnkiCram, isAnkiReset, isValidAnkiReview } from "./review-import";
import { type AnkiScheduleContext, resolveAnkiScheduleClock } from "./source-study-day";
import type { AnkiCard, AnkiDeckConfig, AnkiRevlogEntry } from "./types";

export type AnkiMemoryOutcome =
  | "snapshot"
  | "replayed_history"
  | "seeded_history"
  | "estimated"
  | "uninitialized";

type AnkiMemory = Pick<
  SchedulingState,
  "stability" | "difficulty" | "lastReviewAt" | "lastReviewStudyDay"
> & {
  readonly outcome: AnkiMemoryOutcome;
};

interface MigrateAnkiMemoryInput {
  readonly card: AnkiCard;
  readonly history: readonly AnkiRevlogEntry[];
  readonly context: AnkiScheduleContext;
  readonly sourcePreset?: AnkiDeckConfig;
  readonly targetPreset: DeckPresetConfig;
}

function selectHistory(
  history: readonly AnkiRevlogEntry[],
  context: AnkiScheduleContext,
  cutoff: number,
) {
  let learningStart: number | undefined;
  let firstGrade: number | undefined;
  // Anki f2016e0, scheduler/fsrs/params.rs: find the latest learning run or first
  // retained interday grade since the last reset; cram entries do not break a run.
  for (let index = history.length - 1; index >= 0; index--) {
    const row = history[index];
    if (!row || isAnkiCram(row)) continue;
    const rated = ankiRating(row, context) !== null;
    if (rated && row.id > cutoff && (row.interval >= 1 || row.interval <= -86_400))
      firstGrade = index;
    if (rated && row.reviewKind === 0) learningStart = index;
    else if (isAnkiReset(row) || learningStart !== undefined) break;
  }
  if (
    learningStart !== undefined &&
    learningStart < history.length - 1 &&
    (history[learningStart]?.id ?? 0) < cutoff
  )
    learningStart = undefined;
  const start = learningStart ?? firstGrade;
  return {
    complete: learningStart !== undefined,
    grades:
      start === undefined
        ? []
        : history
            .slice(start)
            .filter((row) => !isAnkiCram(row) && ankiRating(row, context) !== null),
  };
}

function seedFromInterval(
  weights: readonly number[],
  ease: number,
  interval: number,
  retention: number,
) {
  // fsrs-rs 6.6.2, memory_state_from_sm2: invert the forgetting curve and use
  // SM-2 ease to infer difficulty under the successful recall stability formula.
  const [w8, w9, w10] = weights.slice(8, 11) as [number, number, number];
  const decay = -(weights[20] ?? 0);
  const stability =
    (Math.max(interval, 0.001) * Math.expm1(Math.log(0.9) / decay)) /
    Math.expm1(Math.log(retention) / decay);
  const difficulty =
    11 - (ease - 1) / (Math.exp(w8) * stability ** -w9 * Math.expm1((1 - retention) * w10));
  return { stability, difficulty: Math.max(1, Math.min(10, difficulty)) };
}

function compatibleSnapshot(input: MigrateAnkiMemoryInput, weights: readonly number[]) {
  const {
    card,
    context: { collection },
    sourcePreset,
    targetPreset,
  } = input;
  const data = card.data;
  const fsrs = collection.rawConfig.fsrs;
  if (!data || fsrs === false || fsrs === 0 || !targetPreset.enableShortTerm || !sourcePreset)
    return null;
  const { fsrsParams6, fsrsParams5, fsrsParams4 } = sourcePreset;
  const usesDefaultFsrs6 =
    !fsrsParams6.length &&
    !fsrsParams5.length &&
    !fsrsParams4.length &&
    data.decay !== null &&
    Math.abs(data.decay - 0.1542) <= 0.0005;
  const sourceWeights = usesDefaultFsrs6
    ? normalizeFsrsWeights({ ...targetPreset, fsrsWeights: [] })
    : fsrsParams6.map((weight) => ankiFloat(weight, collection));
  if (
    sourceWeights.length !== 21 ||
    sourceWeights.some((weight, index) => weight !== weights[index])
  )
    return null;
  const {
    fsrsStability: stability,
    fsrsDifficulty: difficulty,
    fsrsDesiredRetention: retention,
    decay,
  } = data;
  if (
    stability === null ||
    !(stability >= 0.001 && stability <= 36_500) ||
    difficulty === null ||
    !(difficulty >= 1 && difficulty <= 10) ||
    (decay !== null && !(Math.abs(decay - (weights[20] ?? 0)) <= 0.0005)) ||
    (retention !== null &&
      !(
        retention >= 0.7 &&
        retention <= 0.99 &&
        Math.abs(retention - targetPreset.desiredRetention) <= 0.00500001
      ))
  )
    return null;
  return { stability, difficulty };
}

export function migrateAnkiMemory(
  input: MigrateAnkiMemoryInput,
  clock = resolveAnkiScheduleClock(input.context),
): AnkiMemory {
  const { card, history, context, sourcePreset, targetPreset } = input;
  const ordered = history
    .filter((row) => isValidAnkiReview(row, context.now))
    .sort((a, b) => a.id - b.id);
  const lastReset = ordered.findLast(isAnkiReset)?.id ?? 0;
  const lastGrade =
    ordered.findLast(
      (row) => row.id > lastReset && !isAnkiCram(row) && ankiRating(row, context) !== null,
    )?.id ?? null;
  const logged = card.data?.lastReviewTimeSecs;
  const loggedAt = logged === null || logged === undefined ? null : logged * 1000;
  const validLoggedAt =
    loggedAt !== null &&
    Number.isSafeInteger(loggedAt) &&
    loggedAt > 0 &&
    (loggedAt > lastReset || (lastGrade !== null && lastGrade > lastReset)) &&
    loggedAt <= context.now &&
    (lastGrade === null || loggedAt >= lastGrade - 999);
  const finish = (
    outcome: AnkiMemoryOutcome,
    memory: { stability: number; difficulty: number } | null,
    lastReviewAt: number | null,
  ): AnkiMemory => ({
    outcome,
    stability: memory?.stability ?? null,
    difficulty: memory?.difficulty ?? null,
    lastReviewAt,
    lastReviewStudyDay:
      lastReviewAt === null
        ? null
        : clock
          ? addStudyDays(getStudyDay(context.now, context.receiving), -clock.daysAgo(lastReviewAt))
          : getStudyDay(lastReviewAt, context.receiving),
  });
  if (card.cardType === 0) return finish("uninitialized", null, null);

  const model = createFsrsModel(targetPreset);
  const weights = model.config.weights;
  const snapshot = compatibleSnapshot(input, weights);
  const snapshotAt = validLoggedAt ? loggedAt : lastGrade;
  if (snapshot && snapshotAt !== null && (loggedAt === null || validLoggedAt))
    return finish("snapshot", snapshot, snapshotAt);

  const ignoreBefore = sourcePreset?.ignoreRevlogsBeforeDate ?? "";
  const cutoff = /^\d{4}-\d{2}-\d{2}$/.test(ignoreBefore) ? Date.parse(ignoreBefore) || 0 : 0;
  const { grades, complete } = selectHistory(ordered, context, cutoff);
  const configuredRetention = sourcePreset?.historicalRetention ?? 0.9;
  const retention =
    Number.isFinite(configuredRetention) && configuredRetention !== 0
      ? Math.min(0.97, Math.max(0.7, configuredRetention))
      : 0.9;
  const first = grades[0];
  if (first && (clock || grades.length === 1)) {
    let memory: { stability: number; difficulty: number } | null = null;
    let previous = first.id;
    const encodedDifficulty = first.factor >= 100 && first.factor <= 1100;
    if (!complete && (first.factor === 0 || first.factor >= 1300 || encodedDifficulty)) {
      memory = seedFromInterval(
        weights,
        (first.factor || 2500) / 1000,
        Math.max(1, first.interval),
        retention,
      );
      if (encodedDifficulty) memory.difficulty = 1 + (first.factor - 100) * 0.009;
    }
    if (complete || memory) {
      for (const row of complete ? grades : grades.slice(1)) {
        const rating = ankiRating(row, context);
        if (rating === null) continue;
        const elapsedDays = clock ? clock.daysAgo(previous) - clock.daysAgo(row.id) : 0;
        memory = model.step({ memoryState: memory, elapsedDays, rating });
        previous = row.id;
      }
      return finish(complete ? "replayed_history" : "seeded_history", memory, previous);
    }
  }
  const lastReviewAt = validLoggedAt ? loggedAt : lastGrade;
  if (card.interval > 0 && card.factor >= 1300) {
    const estimated = seedFromInterval(weights, card.factor / 1000, card.interval, retention);
    return finish("estimated", estimated, lastReviewAt);
  }
  return finish("uninitialized", null, lastReviewAt);
}
