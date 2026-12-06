import { sql } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { cards } from "../schema";
import { type CardQueueBucket, cardQueueBucket } from "./card-queue-bucket";
import type { ResolvedStatsScope } from "./scope";

type CardCountBucket = "suspended" | "buried" | CardQueueBucket;

export interface CardCounts {
  readonly totalCards: number;
  readonly totalNotes: number;
  readonly countsByBucket: Readonly<Record<CardCountBucket, number>>;
  readonly relearningCount: number;
}

export function queryCardCounts(
  connection: OpenStudyDatabase,
  scope: ResolvedStatsScope,
): CardCounts {
  const scopedCards = connection.db
    .select({
      noteId: cards.noteId,
      state: cards.state,
      bucket: sql<CardCountBucket>`case
        when ${cards.suspended} then 'suspended'
        when ${cards.buriedUntilDay} >= ${scope.currentStudyDay} then 'buried'
        else ${cardQueueBucket}
      end`.as("bucket"),
    })
    .from(cards)
    .where(scope.activeCardsWhere)
    .as("scoped_cards");
  const countBucket = (bucket: CardCountBucket) =>
    sql<number>`count(*) filter (where ${scopedCards.bucket} = ${bucket})`;
  const row = connection.db
    .select({
      totalCards: sql<number>`count(*)`,
      totalNotes: sql<number>`count(distinct ${scopedCards.noteId})`,
      suspended: countBucket("suspended"),
      buried: countBucket("buried"),
      new: countBucket("new"),
      learning: countBucket("learning"),
      young: countBucket("young"),
      mature: countBucket("mature"),
      relearningCount: sql<number>`count(*) filter (where ${scopedCards.bucket} = 'learning' and ${scopedCards.state} = 'relearning')`,
    })
    .from(scopedCards)
    .get();
  if (!row) throw new Error("Card Counts aggregate returned no row.");
  const { totalCards, totalNotes, relearningCount, ...countsByBucket } = row;
  return { totalCards, totalNotes, countsByBucket, relearningCount };
}
