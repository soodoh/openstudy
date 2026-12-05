import {
  DEFAULT_DECK_PRESET_CONFIG,
  type DeckPresetConfig,
  type FilteredDeck,
  type NewCardMix,
  type NewSortOrder,
  parseSearchQuery,
  type ReviewSortOrder,
  type SearchExpr,
} from "@openstudy/domain";
import { ankiNameKey } from "./export-names";
import { ANKI_FILTERED_DECK_ORDER, mapAnkiFilteredDeck } from "./filtered-deck-import";
import type { DecodedDeckConfigBlob } from "./protobuf";
import type { AnkiDeckCommon, AnkiFilteredDeck } from "./types";

export const ANKI_EMPTY_DECK_COMMON: AnkiDeckCommon = {
  studyCollapsed: false,
  browserCollapsed: false,
  lastDayStudied: 0,
  newStudied: 0,
  reviewStudied: 0,
  learningStudied: 0,
  millisecondsStudied: 0,
};

const NEW_MIX: Record<NewCardMix, number> = { mix: 0, after_reviews: 1, before_reviews: 2 };
const NEW_ORDER: Record<NewSortOrder, number> = { sequential: 1, random: 4 };
const REVIEW_ORDER: Record<ReviewSortOrder, number | null> = {
  due_then_random: 0,
  ascending_intervals: 3,
  descending_intervals: 4,
  random: 8,
  due_then_descending_retrievability: null,
  due_then_ascending_retrievability: null,
};

export function encodeAnkiDeckPreset(config: DeckPresetConfig) {
  const issues: string[] = [];
  if (REVIEW_ORDER[config.reviewSortOrder] === null)
    issues.push("Unsupported Deck Preset Review order was replaced with due date order.");
  if (config.enableShortTerm !== DEFAULT_DECK_PRESET_CONFIG.enableShortTerm)
    issues.push("OpenStudy's per-preset short-term FSRS switch is not exported.");
  const blob: DecodedDeckConfigBlob = {
    learnSteps: config.learningStepsMinutes,
    relearnSteps: config.relearningStepsMinutes,
    fsrsParams4: config.fsrsWeights.length === 17 ? config.fsrsWeights : [],
    fsrsParams5: config.fsrsWeights.length === 19 ? config.fsrsWeights : [],
    fsrsParams6: config.fsrsWeights.length === 21 ? config.fsrsWeights : [],
    easyDaysPercentages: [
      config.easyDays.mon,
      config.easyDays.tue,
      config.easyDays.wed,
      config.easyDays.thu,
      config.easyDays.fri,
      config.easyDays.sat,
      config.easyDays.sun,
    ],
    newPerDay: config.newPerDay,
    reviewsPerDay: config.reviewsPerDay,
    initialEase: 2.5,
    easyMultiplier: 1.3,
    hardMultiplier: 1.2,
    lapseMultiplier: 0,
    intervalMultiplier: 1,
    maximumReviewInterval: config.maximumInterval,
    minimumLapseInterval: 1,
    graduatingIntervalGood: 1,
    graduatingIntervalEasy: 4,
    newCardInsertOrder: "due",
    leechAction: config.leechAction,
    leechThreshold: config.leechThreshold,
    disableAutoplay: false,
    capAnswerTimeToSecs: config.maxAnswerSeconds,
    showTimer: false,
    skipQuestionWhenReplayingAnswer: false,
    buryNew: config.buryNewSiblings,
    buryReviews: config.buryReviewSiblings,
    buryInterdayLearning: config.buryInterdayLearningSiblings,
    newMix: NEW_MIX[config.newCardMix],
    interdayLearningMix: 0,
    newCardSortOrder: NEW_ORDER[config.newSortOrder],
    newCardGatherPriority: 1,
    reviewOrder: REVIEW_ORDER[config.reviewSortOrder] ?? 0,
    desiredRetention: config.desiredRetention,
    historicalRetention: 0.9,
    stopTimerOnAnswer: false,
    waitForAudio: true,
    ignoreRevlogsBeforeDate: "",
  };
  return { blob, issues };
}

interface RenamedSearchTargets {
  readonly renamedDeckPaths: ReadonlySet<string>;
  readonly renamedNoteTypes: ReadonlySet<string>;
  readonly renamedTemplates: ReadonlySet<string>;
}

function searchUsesRenamedTarget(expr: SearchExpr, renamed: RenamedSearchTargets): boolean {
  switch (expr.kind) {
    case "and":
    case "or":
      return expr.children.some((child) => searchUsesRenamedTarget(child, renamed));
    case "not":
    case "group":
      return searchUsesRenamedTarget(expr.child, renamed);
    case "predicate": {
      const predicate = expr.predicate;
      switch (predicate.type) {
        case "note_type":
          return renamed.renamedNoteTypes.has(ankiNameKey(predicate.name));
        case "card_template":
          return renamed.renamedTemplates.has(ankiNameKey(predicate.name));
        case "deck": {
          const path = ankiNameKey(predicate.path);
          return [...renamed.renamedDeckPaths].some(
            (renamedPath) => renamedPath === path || renamedPath.startsWith(`${path}::`),
          );
        }
        case "text":
        case "tag":
        case "tag_none":
        case "field":
        case "is":
        case "has":
        case "prop":
        case "added":
        case "rated":
          return false;
        default: {
          const exhaustive: never = predicate;
          throw new Error(`Unhandled search predicate: ${String(exhaustive)}`);
        }
      }
    }
  }
}

export function encodeAnkiFilteredDeck(
  deck: FilteredDeck,
  id: number,
  renamed: RenamedSearchTargets,
): AnkiFilteredDeck | null {
  const result: AnkiFilteredDeck = {
    kind: "filtered",
    id,
    name: deck.name,
    common: ANKI_EMPTY_DECK_COMMON,
    modifiedSecs: Math.floor(deck.updatedAt / 1000),
    reschedule: deck.reschedule,
    searchTerms: deck.filters.map(({ search, limit, order }) => ({
      search,
      limit,
      order: ANKI_FILTERED_DECK_ORDER[order],
    })),
    legacyDelays: [],
    previewDelay: 0,
    previewAgainSecs: Math.round(deck.cramDelays.againMinutes * 60),
    previewHardSecs: Math.round(deck.cramDelays.hardMinutes * 60),
    previewGoodSecs: Math.round(deck.cramDelays.goodMinutes * 60),
  };
  if (!mapAnkiFilteredDeck(result).ok) return null;
  for (const { search } of result.searchTerms) {
    const { ast } = parseSearchQuery(search);
    if (ast && searchUsesRenamedTarget(ast, renamed)) return null;
  }
  return result;
}
