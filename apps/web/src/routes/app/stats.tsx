import { createFileRoute, redirect } from "@tanstack/react-router";
import { useCollection } from "../../components/collection-context";
import { CardCountsPanel } from "../../components/stats/card-counts-panel";
import { FutureDuePanel } from "../../components/stats/future-due-panel";
import { StatsScopeControls } from "../../components/stats/stats-scope-controls";
import { TodaySummaryPanel } from "../../components/stats/today-summary-panel";
import { TrueRetentionPanel } from "../../components/stats/true-retention-panel";
import { getHttpErrorStatus } from "../../lib/http-error";
import type { StatsScope } from "../../server/runtime-registry";
import { getCollectionStatsFn } from "../../server/stats-fns";

interface StatsSearchParams {
  readonly deckId?: string;
  readonly q?: string;
}

function scopeFromSearch(search: StatsSearchParams): StatsScope {
  if (search.q !== undefined) return { kind: "search", query: search.q };
  if (search.deckId) return { kind: "deck", deckId: search.deckId };
  return { kind: "collection" };
}

function searchFromScope(scope: StatsScope): StatsSearchParams {
  switch (scope.kind) {
    case "collection":
      return {};
    case "deck":
      return { deckId: scope.deckId };
    case "search":
      return { q: scope.query };
  }
}

export const Route = createFileRoute("/app/stats")({
  validateSearch: (search: Record<string, unknown>): StatsSearchParams =>
    typeof search.q === "string"
      ? { q: search.q }
      : typeof search.deckId === "string" && search.deckId.length > 0
        ? { deckId: search.deckId }
        : {},
  loaderDeps: ({ search }) => scopeFromSearch(search),
  loader: async ({ deps }) => {
    try {
      const result = await getCollectionStatsFn({ data: deps });
      if (result.status === "unauthenticated") throw redirect({ to: "/sign-in" });
      return result.stats;
    } catch (error) {
      if (getHttpErrorStatus(error) === 403) throw redirect({ to: "/sign-in" });
      throw error;
    }
  },
  component: StatsPage,
});

function StatsPage() {
  const stats = Route.useLoaderData();
  const scope = scopeFromSearch(Route.useSearch());
  const navigate = Route.useNavigate();
  const { overview } = useCollection();

  return (
    <section className="min-w-0 space-y-5">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Stats</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          See what you studied on the current Study Day.
        </p>
      </header>
      <StatsScopeControls
        scope={scope}
        decks={overview?.decks ?? []}
        onScopeChange={(nextScope) =>
          void navigate({ to: "/app/stats", search: searchFromScope(nextScope) })
        }
      />
      {stats.status === "ready" ? (
        <>
          <TodaySummaryPanel currentStudyDay={stats.currentStudyDay} today={stats.today} />
          <CardCountsPanel counts={stats.cardCounts} />
          <FutureDuePanel currentStudyDay={stats.currentStudyDay} futureDue={stats.futureDue} />
          <TrueRetentionPanel retention={stats.trueRetention} />
        </>
      ) : (
        <div
          role="alert"
          className="min-w-0 break-words rounded-lg border border-border bg-card p-4 text-sm"
        >
          {stats.status === "invalid_search" ? (
            <>
              <p className="font-semibold">Invalid Search query</p>
              <ul className="mt-1 list-disc pl-5">
                {stats.diagnostics.map((diagnostic) => (
                  <li key={`${diagnostic.code}:${diagnostic.span.start}:${diagnostic.span.end}`}>
                    {diagnostic.message}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            "Deck not found. Choose another Stats scope."
          )}
        </div>
      )}
    </section>
  );
}
