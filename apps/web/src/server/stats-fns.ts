import { isHistoricalStatsWindow } from "@openstudy/domain";
import { createServerFn } from "@tanstack/react-start";
import type { CollectionStatsData, CollectionStatsRequest, StatsScope } from "./runtime-registry";
import { withSessionCollection } from "./server-fn-session";

type CollectionStatsPageData =
  | { readonly status: "unauthenticated" }
  | { readonly status: "ok"; readonly stats: CollectionStatsData };

function validateScope(scope: StatsScope): StatsScope {
  switch (scope?.kind) {
    case "collection":
      return { kind: "collection" };
    case "deck":
      if (typeof scope.deckId === "string" && scope.deckId.length > 0) {
        return { kind: "deck", deckId: scope.deckId };
      }
      break;
    case "search":
      if (typeof scope.query === "string") return { kind: "search", query: scope.query };
      break;
  }
  throw new Error("Invalid Stats scope.");
}

export const getCollectionStatsFn = createServerFn({ method: "GET" })
  .validator((input: CollectionStatsRequest): CollectionStatsRequest => {
    if (!isHistoricalStatsWindow(input?.historicalWindow)) {
      throw new Error("Invalid historical Stats window.");
    }
    return {
      scope: validateScope(input.scope),
      heatmapYear: Number.isInteger(input.heatmapYear) ? input.heatmapYear : undefined,
      historicalWindow: input.historicalWindow,
      includeSuspended: input.includeSuspended === true,
    };
  })
  .handler(
    ({ data }): Promise<CollectionStatsPageData> =>
      withSessionCollection(
        ({ collection }) => collection.getCollectionStats(data),
        (stats) => ({ status: "ok", stats }),
      ),
  );
