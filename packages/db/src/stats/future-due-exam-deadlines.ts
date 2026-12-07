import { type FutureDueExamDeadline, summarizeExamDeadlines } from "@openstudy/scheduler";
import { and, eq, isNull, type SQL, sql } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { mapDeckRow } from "../row-mappers";
import { cards, decks } from "../schema";
import { getFutureDueTiming } from "./future-due-timing";
import type { ResolvedStatsScope } from "./scope";

export type { FutureDueExamDeadline } from "@openstudy/scheduler";

export function queryFutureDueExamDeadlines(
  connection: OpenStudyDatabase,
  scope: ResolvedStatsScope,
): FutureDueExamDeadline[] {
  const activeDecks = connection.db
    .select()
    .from(decks)
    .where(and(eq(decks.collectionId, scope.collectionId), isNull(decks.trashedAt)))
    .all()
    .map(mapDeckRow);
  return summarizeExamDeadlines({
    activeDecks,
    scopeDeckId: scope.scope.kind === "deck" ? scope.scope.deckId : null,
    requireScopedCards: scope.scope.kind === "search",
    currentStudyDay: scope.currentStudyDay,
    workloadByHomeDeckId: () => {
      const timing = getFutureDueTiming(scope.currentStudyDay);
      const countEligible = (predicate: SQL) =>
        sql<number>`count(*) filter (where not ${cards.suspended} and ${predicate})`;
      const rows = connection.db
        .select({
          homeDeckId: cards.deckId,
          newCount: countEligible(sql`${cards.state} = 'new'`),
          overdueCount: countEligible(sql`${cards.state} <> 'new' and ${timing.overdue}`),
          scheduledCount: countEligible(
            sql`${cards.state} <> 'new' and ${timing.studyDay} is not null and not (${timing.overdue})`,
          ),
        })
        .from(cards)
        .where(scope.activeCardsWhere)
        .groupBy(cards.deckId)
        .all();
      return new Map(rows.map(({ homeDeckId, ...workload }) => [homeDeckId, workload]));
    },
  });
}
