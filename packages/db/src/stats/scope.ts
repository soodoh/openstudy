import type { SearchDiagnostic, StudyDay } from "@openstudy/domain";
import { and, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import { evaluateCollectionSearchCardIds } from "../browser-queries";
import type { OpenStudyDatabase } from "../client";
import { collectDeckSubtreeIds } from "../commands/shared";
import { computeStudyDay } from "../deck-counts";
import { cards, collections, decks } from "../schema";

export type StatsScope =
  | { readonly kind: "collection" }
  | { readonly kind: "deck"; readonly deckId: string }
  | { readonly kind: "search"; readonly query: string };

export interface ResolvedStatsScope {
  readonly status: "ready";
  readonly scope: StatsScope;
  readonly collectionId: string;
  readonly currentStudyDay: StudyDay;
  readonly activeCardsWhere: SQL;
}

export type StatsScopeResolution =
  | ResolvedStatsScope
  | { readonly status: "invalid_search"; readonly diagnostics: readonly SearchDiagnostic[] }
  | { readonly status: "deck_not_found" }
  | { readonly status: "collection_not_found" };

function scopedCardMembership(
  connection: OpenStudyDatabase,
  collectionId: string,
  scope: StatsScope,
  now: number,
):
  | { readonly status: "ready"; readonly where?: SQL }
  | Extract<StatsScopeResolution, { status: "invalid_search" | "deck_not_found" }> {
  switch (scope.kind) {
    case "collection":
      return { status: "ready" };
    case "deck": {
      const root = connection.db
        .select({ id: decks.id })
        .from(decks)
        .where(
          and(
            eq(decks.id, scope.deckId),
            eq(decks.collectionId, collectionId),
            isNull(decks.trashedAt),
          ),
        )
        .get();
      if (!root) return { status: "deck_not_found" };
      const subtreeIds = collectDeckSubtreeIds({ connection, collectionId, now }, root.id, {
        activeOnly: true,
      });
      return { status: "ready", where: inArray(cards.deckId, subtreeIds) };
    }
    case "search": {
      const result = evaluateCollectionSearchCardIds(connection, collectionId, scope.query, now);
      if (!result.valid) return { status: "invalid_search", diagnostics: result.diagnostics };
      // A single bound parameter keeps large Search matches below SQLite's bind variable limit.
      return {
        status: "ready",
        where: inArray(
          cards.id,
          sql`(select value from json_each(${JSON.stringify(result.cardIds)}))`,
        ),
      };
    }
  }
}

export function resolveStatsScope(
  connection: OpenStudyDatabase,
  collectionId: string,
  scope: StatsScope,
  now = Date.now(),
): StatsScopeResolution {
  const clock = connection.db
    .select({ timezone: collections.timezone, dayRolloverHour: collections.dayRolloverHour })
    .from(collections)
    .where(eq(collections.id, collectionId))
    .get();
  if (!clock) return { status: "collection_not_found" };
  const membership = scopedCardMembership(connection, collectionId, scope, now);
  if (membership.status !== "ready") return membership;
  const activeCards = sql`${eq(cards.collectionId, collectionId)} and ${isNull(cards.trashedAt)}`;
  return {
    status: "ready",
    scope,
    collectionId,
    currentStudyDay: computeStudyDay(now, clock.timezone, clock.dayRolloverHour),
    activeCardsWhere: membership.where ? sql`${activeCards} and ${membership.where}` : activeCards,
  };
}
