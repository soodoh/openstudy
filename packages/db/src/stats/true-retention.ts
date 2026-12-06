import type { StudyDay } from "@openstudy/domain";
import { addStudyDays, resolveDeckDesiredRetention } from "@openstudy/scheduler";
import { and, eq, gte, inArray, isNotNull, isNull, lt, lte, or, type SQL, sql } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { mapDeckPresetRow, mapDeckRow } from "../row-mappers";
import { cards, deckPresets, decks, reviews } from "../schema";
import { eligibleReviewsWhere } from "./eligible-reviews";
import type { ResolvedStatsScope } from "./scope";

interface RetentionCounts {
  readonly passed: number;
  readonly total: number;
}

interface RetentionWindow {
  readonly young: RetentionCounts;
  readonly mature: RetentionCounts;
  readonly total: RetentionCounts;
}

export interface TrueRetention {
  readonly windows: Readonly<Record<"today" | "7d" | "30d" | "365d" | "all", RetentionWindow>>;
  readonly desiredRetention: number | null;
}

const passedRating = inArray(reviews.rating, [2, 3, 4]);
const youngInterval = lt(reviews.scheduledDaysBefore, 21);
const matureInterval = gte(reviews.scheduledDaysBefore, 21);

function countReviews(interval: SQL, window?: SQL, rating?: SQL) {
  return sql<number>`count(*) filter (where ${and(interval, window, rating)})`;
}

function windowCounts(window?: SQL) {
  return {
    youngPassed: countReviews(youngInterval, window, passedRating),
    youngTotal: countReviews(youngInterval, window),
    maturePassed: countReviews(matureInterval, window, passedRating),
    matureTotal: countReviews(matureInterval, window),
  };
}

function retentionWindow(
  counts: Record<keyof ReturnType<typeof windowCounts>, number>,
): RetentionWindow {
  const { youngPassed, youngTotal, maturePassed, matureTotal } = counts;
  return {
    young: { passed: youngPassed, total: youngTotal },
    mature: { passed: maturePassed, total: matureTotal },
    total: { passed: youngPassed + maturePassed, total: youngTotal + matureTotal },
  };
}

function trailingStudyDays(today: StudyDay, days: number) {
  return and(gte(reviews.studyDay, addStudyDays(today, 1 - days)), lte(reviews.studyDay, today));
}

function queryUniformDesiredRetention(connection: OpenStudyDatabase, scope: ResolvedStatsScope) {
  const activeHomeDeckIds = connection.db
    .selectDistinct({ id: cards.deckId })
    .from(cards)
    .where(scope.activeCardsWhere);
  const homeDecks = connection.db
    .select({ deck: decks, preset: deckPresets })
    .from(decks)
    .innerJoin(
      deckPresets,
      and(eq(deckPresets.id, decks.presetId), eq(deckPresets.collectionId, decks.collectionId)),
    )
    .where(inArray(decks.id, activeHomeDeckIds))
    .all();

  let uniformTarget: number | null = null;
  for (const { deck, preset } of homeDecks) {
    const target = resolveDeckDesiredRetention(
      mapDeckPresetRow(preset).config,
      mapDeckRow(deck).overrides,
    );
    if (uniformTarget !== null && target !== uniformTarget) return null;
    uniformTarget = target;
  }
  return uniformTarget;
}

export function queryTrueRetention(
  connection: OpenStudyDatabase,
  scope: ResolvedStatsScope,
): TrueRetention {
  const today = scope.currentStudyDay;
  const windows = connection.db
    .select({
      today: windowCounts(eq(reviews.studyDay, today)),
      "7d": windowCounts(trailingStudyDays(today, 7)),
      "30d": windowCounts(trailingStudyDays(today, 30)),
      "365d": windowCounts(trailingStudyDays(today, 365)),
      all: windowCounts(),
    })
    .from(reviews)
    .where(
      and(
        eligibleReviewsWhere(connection, scope),
        eq(reviews.kind, "review"),
        isNotNull(reviews.rating),
        gte(reviews.scheduledDaysBefore, 1),
        or(isNull(reviews.elapsedDays), gte(reviews.elapsedDays, 1)),
      ),
    )
    .get();
  if (!windows) throw new Error("True Retention aggregate returned no row.");
  return {
    windows: {
      today: retentionWindow(windows.today),
      "7d": retentionWindow(windows["7d"]),
      "30d": retentionWindow(windows["30d"]),
      "365d": retentionWindow(windows["365d"]),
      all: retentionWindow(windows.all),
    },
    desiredRetention: queryUniformDesiredRetention(connection, scope),
  };
}
