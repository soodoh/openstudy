import { getDeckAncestorIds, resolveDeckPath, type StudyDay } from "@openstudy/domain";
import { diffStudyDays, resolveEffectiveExamDeadline } from "@openstudy/scheduler";
import { and, eq, isNull, type SQL, sql } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { mapDeckRow } from "../row-mappers";
import { cards, decks } from "../schema";
import { getFutureDueTiming } from "./future-due-timing";
import type { ResolvedStatsScope } from "./scope";

export interface FutureDueExamDeadline {
  readonly sourceDeckId: string;
  readonly deckPath: string;
  readonly targetDate: StudyDay;
  readonly daysUntilTarget: number;
  readonly newCount: number;
  readonly overdueCount: number;
  readonly scheduledCount: number;
}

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
  if (!activeDecks.some((deck) => deck.overrides?.examDeadline)) return [];

  const decksById = new Map(activeDecks.map((deck) => [deck.id, deck]));
  const sourceIdByHomeDeck = new Map<string, string>();
  const summaries = new Map<string, FutureDueExamDeadline>();
  for (const deck of activeDecks) {
    const ancestorIds = getDeckAncestorIds(deck.id, decksById);
    if (ancestorIds.some((id) => !decksById.has(id))) continue;
    if (
      scope.scope.kind === "deck" &&
      deck.id !== scope.scope.deckId &&
      !ancestorIds.includes(scope.scope.deckId)
    ) {
      continue;
    }
    // Resolve before filtering by date: a past override still supersedes its ancestor's deadline.
    const resolved = resolveEffectiveExamDeadline(deck.id, decksById);
    if (!resolved || resolved.examDeadline.targetDate <= scope.currentStudyDay) continue;
    const {
      sourceDeckId,
      examDeadline: { targetDate },
    } = resolved;
    sourceIdByHomeDeck.set(deck.id, sourceDeckId);
    if (!summaries.has(sourceDeckId)) {
      summaries.set(sourceDeckId, {
        sourceDeckId,
        deckPath: resolveDeckPath(sourceDeckId, decksById),
        targetDate,
        daysUntilTarget: diffStudyDays(scope.currentStudyDay, targetDate),
        newCount: 0,
        overdueCount: 0,
        scheduledCount: 0,
      });
    }
  }
  if (summaries.size === 0) return [];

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
  const matchedSources = new Set<string>();
  for (const { homeDeckId, newCount, overdueCount, scheduledCount } of rows) {
    const sourceDeckId = sourceIdByHomeDeck.get(homeDeckId);
    if (sourceDeckId === undefined) continue;
    const summary = summaries.get(sourceDeckId);
    if (!summary) continue;
    matchedSources.add(sourceDeckId);
    summaries.set(sourceDeckId, {
      ...summary,
      newCount: summary.newCount + newCount,
      overdueCount: summary.overdueCount + overdueCount,
      scheduledCount: summary.scheduledCount + scheduledCount,
    });
  }

  return [...summaries.values()]
    .filter(({ sourceDeckId }) => scope.scope.kind !== "search" || matchedSources.has(sourceDeckId))
    .sort((a, b) => a.daysUntilTarget - b.daysUntilTarget || a.deckPath.localeCompare(b.deckPath));
}
