import {
  type OpenStudyDatabase,
  queryCardCounts,
  queryFsrsDistributions,
  queryFutureDue,
  queryTodaySummary,
  queryTrueRetention,
  resolveStatsScope,
} from "@openstudy/db";
import { resolveUserCollectionId } from "./collection-access";
import type { CollectionQueryResult, CollectionStatsData, StatsScope } from "./runtime-registry";

export function getUserCollectionStats(
  database: OpenStudyDatabase,
  userId: string,
  scope: StatsScope,
  now?: number,
  includeSuspended = false,
): CollectionQueryResult<CollectionStatsData> {
  const collection = resolveUserCollectionId(database, userId);
  if (!collection.ok) return collection;

  const resolved = resolveStatsScope(database, collection.collectionId, scope, now);
  switch (resolved.status) {
    case "collection_not_found":
      return { ok: false, status: 404, error: "Collection not found." };
    case "deck_not_found":
    case "invalid_search":
      return { ok: true, data: resolved };
    case "ready":
      return {
        ok: true,
        data: {
          status: "ready",
          currentStudyDay: resolved.currentStudyDay,
          today: queryTodaySummary(database, resolved),
          cardCounts: queryCardCounts(database, resolved),
          futureDue: queryFutureDue(database, resolved),
          trueRetention: queryTrueRetention(database, resolved),
          fsrsDistributions: queryFsrsDistributions(database, resolved, includeSuspended),
        },
      };
  }
}
