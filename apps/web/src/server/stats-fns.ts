import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders, setResponseStatus } from "@tanstack/react-start/server";
import {
  type CollectionStatsData,
  getGlobalInstanceRuntime,
  type StatsScope,
} from "./runtime-registry";

type CollectionStatsPageData =
  | { readonly status: "unauthenticated" }
  | { readonly status: "ok"; readonly stats: CollectionStatsData };

type CollectionStatsRequest = StatsScope & { readonly includeSuspended?: boolean };

export const getCollectionStatsFn = createServerFn({ method: "GET" })
  .validator((input: CollectionStatsRequest): CollectionStatsRequest => {
    const includeSuspended = input?.includeSuspended === true;
    switch (input?.kind) {
      case "collection":
        return { kind: "collection", includeSuspended };
      case "deck":
        if (typeof input.deckId === "string" && input.deckId.length > 0) {
          return { kind: "deck", deckId: input.deckId, includeSuspended };
        }
        break;
      case "search":
        if (typeof input.query === "string") {
          return { kind: "search", query: input.query, includeSuspended };
        }
        break;
    }
    throw new Error("Invalid Stats scope.");
  })
  .handler(async ({ data }): Promise<CollectionStatsPageData> => {
    const runtime = getGlobalInstanceRuntime();
    const session = await runtime.getActiveSession(getRequestHeaders());
    if (!session) return { status: "unauthenticated" };

    const { includeSuspended, ...scope } = data;
    const result = runtime.getCollectionStats(session.user.id, scope, includeSuspended);
    if (!result.ok) {
      if (result.status === 403) {
        setResponseStatus(403);
        return { status: "unauthenticated" };
      }
      throw new Error(result.error);
    }
    return { status: "ok", stats: result.data };
  });
