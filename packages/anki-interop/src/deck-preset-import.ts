import {
  DEFAULT_DECK_PRESET_CONFIG,
  type DeckPresetConfig,
  type NewCardMix,
  type ReviewSortOrder,
  validateDeckPresetConfig,
} from "@openstudy/domain";
import { normalizeFsrsWeights } from "@openstudy/scheduler";
import type { AnkiCollectionInfo, AnkiDeckConfig } from "./types";

const DEFAULT = DEFAULT_DECK_PRESET_CONFIG;
const NEW_MIX: readonly NewCardMix[] = ["mix", "after_reviews", "before_reviews"];
const REVIEW_ORDER: Readonly<Partial<Record<number, ReviewSortOrder>>> = {
  0: "due_then_random",
  3: "ascending_intervals",
  4: "descending_intervals",
  8: "random",
};
const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

// Recover the shortest decimal that encodes to the source's protobuf float.
export function ankiFloat(value: number, collection: AnkiCollectionInfo): number {
  if (collection.schemaVersion !== 18 || !Number.isFinite(value)) return value;
  for (let precision = 1; precision <= 9; precision++) {
    const decimal = Number(value.toPrecision(precision));
    if (Math.fround(decimal) === value) return decimal;
  }
  return value;
}

export function mapAnkiDeckPreset(source: AnkiDeckConfig, collection: AnkiCollectionInfo) {
  const issues: string[] = [];
  const number = (value: number) => ankiFloat(value, collection);
  const fsrs = collection.rawConfig.fsrs;
  // Old collections have no FSRS switch. Some package exports omit global configuration.
  const liveSm2 =
    fsrs === false ||
    fsrs === 0 ||
    (fsrs === undefined &&
      collection.schemaVersion === 11 &&
      !source.fsrsParams4.length &&
      !source.fsrsParams5.length &&
      !source.fsrsParams6.length);
  if (liveSm2) issues.push("Live SM-2 scheduling is unsupported; using FSRS defaults");
  const customizer = collection.rawConfig.cardStateCustomizer;
  if (typeof customizer === "string" && customizer.trim())
    issues.push("Custom Scheduling JavaScript is unsupported and was not imported");

  const weights = [source.fsrsParams6, source.fsrsParams5, source.fsrsParams4];
  const weightVersion = weights.findIndex((values) => values.length > 0);
  const selected = weights[weightVersion];
  let fsrsWeights = DEFAULT.fsrsWeights;
  if (!liveSm2 && selected) {
    if (selected.length === [21, 19, 17][weightVersion]) fsrsWeights = selected.map(number);
    else issues.push("Invalid FSRS weights; using OpenStudy defaults");
  }

  const newSortOrder =
    source.newCardSortOrder === 4 ||
    (source.newCardSortOrder === 1 && source.newCardGatherPriority === 4)
      ? "random"
      : source.newCardSortOrder === 1 && source.newCardGatherPriority === 1
        ? "sequential"
        : null;
  if (newSortOrder === null)
    issues.push("Unsupported new Card display order; using OpenStudy defaults");
  const reviewSortOrder = REVIEW_ORDER[source.reviewOrder];
  if (reviewSortOrder === undefined)
    issues.push("Unsupported review display order; using OpenStudy defaults");
  if (source.easyDaysPercentages.length !== 0 && source.easyDaysPercentages.length !== 7)
    issues.push("Invalid Easy Days weights; using OpenStudy defaults");
  const easyDays = { ...DEFAULT.easyDays };
  if (source.easyDaysPercentages.length === 7) {
    for (const [index, day] of WEEKDAYS.entries()) {
      const value = source.easyDaysPercentages[index];
      if (value !== undefined) easyDays[day] = number(value);
    }
  }
  const raw = collection.rawConfig;
  const config = {
    ...DEFAULT,
    fsrsWeights,
    desiredRetention:
      source.desiredRetention === 0 ? DEFAULT.desiredRetention : number(source.desiredRetention),
    maximumInterval: source.maximumReviewInterval,
    newPerDay: source.newPerDay,
    reviewsPerDay: source.reviewsPerDay,
    newCardsIgnoreReviewLimit:
      typeof raw.newCardsIgnoreReviewLimit === "boolean"
        ? raw.newCardsIgnoreReviewLimit
        : DEFAULT.newCardsIgnoreReviewLimit,
    learningStepsMinutes: source.learnSteps.map(number),
    relearningStepsMinutes: source.relearnSteps.map(number),
    learnAheadMinutes:
      typeof raw.collapseTime === "number" ? raw.collapseTime / 60 : DEFAULT.learnAheadMinutes,
    newCardMix: NEW_MIX[source.newMix] ?? DEFAULT.newCardMix,
    newSortOrder: newSortOrder ?? DEFAULT.newSortOrder,
    reviewSortOrder: reviewSortOrder ?? DEFAULT.reviewSortOrder,
    buryNewSiblings: source.buryNew,
    buryReviewSiblings: source.buryReviews,
    buryInterdayLearningSiblings: source.buryInterdayLearning,
    leechThreshold: source.leechThreshold,
    leechAction: source.leechAction,
    maxAnswerSeconds: source.capAnswerTimeToSecs,
    easyDays,
  } satisfies DeckPresetConfig;
  if (NEW_MIX[source.newMix] === undefined)
    issues.push("Unsupported new Card mix; using OpenStudy defaults");
  const checked = validateDeckPresetConfig(config);
  if (!checked.ok) {
    for (const { path } of checked.issues) {
      if (path.startsWith("easyDays.")) {
        const day = WEEKDAYS.find((day) => path === `easyDays.${day}`);
        if (day) easyDays[day] = DEFAULT.easyDays[day];
      } else if (Object.hasOwn(DEFAULT, path)) {
        Object.assign(config, { [path]: DEFAULT[path as keyof DeckPresetConfig] });
      }
      issues.push(`Invalid Deck Preset option (${path}); using OpenStudy defaults`);
    }
  }
  const normalized = normalizeFsrsWeights(config);
  if (config.fsrsWeights.length < 21) {
    if (config.fsrsWeights.slice(0, 4).every((weight) => weight > 0)) {
      config.fsrsWeights = normalized;
      issues.push("Legacy FSRS weights normalized for FSRS-6");
    } else {
      config.fsrsWeights = DEFAULT.fsrsWeights;
      issues.push("Invalid FSRS weights; using OpenStudy defaults");
    }
  } else if (
    selected &&
    !liveSm2 &&
    normalized.some((weight, index) => weight !== config.fsrsWeights[index])
  ) {
    config.fsrsWeights = DEFAULT.fsrsWeights;
    issues.push("Invalid FSRS weights; using OpenStudy defaults");
  }
  return { config, issues };
}
