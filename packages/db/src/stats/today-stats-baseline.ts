import type { TodayStatsBaseline } from "@openstudy/domain";
import { and, eq, lt, sql } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { cards, reviews } from "../schema";
import { eligibleReviewsWhere, scheduledReviewKind } from "./eligible-reviews";
import { resolveStatsScope } from "./scope";
import { computeStudyDayStreaks } from "./study-day-streaks";
import { todayStatsCountersSelect } from "./today-summary";

/** Server-only projection for a Collection already resolved by the caller. */
export function queryTodayStatsBaseline(
  connection: OpenStudyDatabase,
  collectionId: string,
  now?: number,
): TodayStatsBaseline | null {
  const scope = resolveStatsScope(connection, collectionId, { kind: "collection" }, now);
  if (scope.status !== "ready") return null;

  const { currentStudyDay } = scope;
  const eligible = eligibleReviewsWhere(connection, scope);
  const today = and(eligible, eq(reviews.studyDay, currentStudyDay));
  const collection = connection.db
    .select(todayStatsCountersSelect)
    .from(reviews)
    .where(today)
    .get();
  if (!collection) throw new Error("Today Stats baseline aggregate returned no row.");

  const homeDecks = connection.db
    .select({ deckId: cards.deckId, ...todayStatsCountersSelect })
    .from(reviews)
    .innerJoin(cards, and(eq(reviews.cardId, cards.id), scope.activeCardsWhere))
    .where(today)
    .groupBy(cards.deckId)
    .all();
  const reviewedCards = connection.db
    .select({ cardId: cards.id, ...todayStatsCountersSelect })
    .from(reviews)
    .innerJoin(cards, and(eq(reviews.cardId, cards.id), scope.activeCardsWhere))
    .where(today)
    .groupBy(cards.id)
    .all();
  const newCards = connection.db
    .select({ cardId: cards.id, count: sql<number>`count(*)` })
    .from(reviews)
    .innerJoin(cards, and(eq(reviews.cardId, cards.id), scope.activeCardsWhere))
    .where(and(today, scheduledReviewKind, eq(reviews.cardStateBefore, "new")))
    .groupBy(cards.id)
    .all();
  const previousDays = connection.db
    .selectDistinct({ studyDay: reviews.studyDay })
    .from(reviews)
    .where(and(eligible, lt(reviews.studyDay, currentStudyDay)))
    .orderBy(reviews.studyDay)
    .all();
  const { streakBeforeToday, studiedYesterday } = computeStudyDayStreaks(
    previousDays.map(({ studyDay }) => studyDay),
    currentStudyDay,
  );

  return {
    currentStudyDay,
    collection,
    byHomeDeck: Object.fromEntries(homeDecks.map(({ deckId, ...counters }) => [deckId, counters])),
    byCard: Object.fromEntries(reviewedCards.map(({ cardId, ...counters }) => [cardId, counters])),
    newCardReviewCounts: Object.fromEntries(newCards.map(({ cardId, count }) => [cardId, count])),
    streakBeforeToday,
    studiedYesterday,
  };
}
