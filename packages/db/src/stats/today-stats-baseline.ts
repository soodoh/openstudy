import type { StudyDay } from "@openstudy/domain";
import { and, eq, lt } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { cards, reviews } from "../schema";
import { eligibleReviewsWhere } from "./eligible-reviews";
import { resolveStatsScope } from "./scope";
import { computeStudyDayStreaks } from "./study-day-streaks";
import { type TodayStatsCounters, todayStatsCountersSelect } from "./today-summary";

export interface TodayStatsBaseline {
  readonly currentStudyDay: StudyDay;
  readonly collection: TodayStatsCounters;
  /** Direct Home Deck counters only. Decks without eligible Reviews today are omitted. */
  readonly byHomeDeck: Readonly<Record<string, TodayStatsCounters>>;
  readonly streakBeforeToday: number;
  readonly studiedYesterday: boolean;
}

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
    streakBeforeToday,
    studiedYesterday,
  };
}
