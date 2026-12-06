import {
  type OpenStudyDatabase,
  queryAnswerButtons,
  queryCalendarHeatmap,
  queryCardCounts,
  queryFsrsDistributions,
  queryFutureDue,
  queryReviewHistory,
  queryTodaySummary,
  queryTrueRetention,
  resolveHistoricalStatsWindow,
  resolveStatsScope,
} from "@openstudy/db";
import { resolveUserCollectionId } from "./collection-access";
import type {
  CollectionQueryResult,
  CollectionStatsData,
  CollectionStatsRequest,
} from "./runtime-registry";

export function getUserCollectionStats(
  database: OpenStudyDatabase,
  userId: string,
  { scope, heatmapYear, historicalWindow, includeSuspended = false }: CollectionStatsRequest,
  now?: number,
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
    case "ready": {
      const window = resolveHistoricalStatsWindow(database, resolved, historicalWindow);
      return {
        ok: true,
        data: {
          status: "ready",
          currentStudyDay: resolved.currentStudyDay,
          today: queryTodaySummary(database, resolved),
          heatmap: queryCalendarHeatmap(database, resolved, heatmapYear),
          reviewHistory: queryReviewHistory(database, resolved, window),
          answerButtons: queryAnswerButtons(database, resolved, window),
          cardCounts: queryCardCounts(database, resolved),
          futureDue: queryFutureDue(database, resolved),
          trueRetention: queryTrueRetention(database, resolved),
          fsrsDistributions: queryFsrsDistributions(database, resolved, includeSuspended),
        },
      };
    }
  }
}
