import { type HistoricalStatsWindow, isHistoricalStatsWindow } from "@openstudy/domain";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useCollection } from "../../components/collection-context";
import { AnswerButtonsPanel } from "../../components/stats/answer-buttons-panel";
import { CalendarHeatmapPanel } from "../../components/stats/calendar-heatmap-panel";
import { CardCountsPanel } from "../../components/stats/card-counts-panel";
import { FsrsDistributionsPanel } from "../../components/stats/fsrs-distributions-panel";
import { FutureDuePanel } from "../../components/stats/future-due-panel";
import { HistoricalStatsWindowControl } from "../../components/stats/historical-stats-window-control";
import { ReviewHistoryPanel } from "../../components/stats/review-history-panel";
import { StatsScopeControls } from "../../components/stats/stats-scope-controls";
import { TodaySummaryPanel } from "../../components/stats/today-summary-panel";
import { TrueRetentionPanel } from "../../components/stats/true-retention-panel";
import { getHttpErrorStatus } from "../../lib/http-error";
import { formatPageTitle } from "../../lib/page-title";
import type { StatsScope } from "../../server/runtime-registry";
import { getCollectionStatsFn } from "../../server/stats-fns";

interface StatsSearchParams {
  readonly deckId?: string;
  readonly q?: string;
  readonly heatmapYear?: number;
  readonly window?: HistoricalStatsWindow;
  readonly includeSuspended?: true;
}

const defaultHistoricalWindow: HistoricalStatsWindow = "1m";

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
  validateSearch: (search: Record<string, unknown>): StatsSearchParams => ({
    q: typeof search.q === "string" ? search.q : undefined,
    deckId:
      typeof search.q !== "string" && typeof search.deckId === "string" && search.deckId.length > 0
        ? search.deckId
        : undefined,
    heatmapYear:
      typeof search.heatmapYear === "number" && Number.isInteger(search.heatmapYear)
        ? search.heatmapYear
        : undefined,
    window: isHistoricalStatsWindow(search.window) ? search.window : undefined,
    includeSuspended: search.includeSuspended === true ? true : undefined,
  }),
  loaderDeps: ({ search }) => ({
    scope: scopeFromSearch(search),
    heatmapYear: search.heatmapYear,
    historicalWindow: search.window ?? defaultHistoricalWindow,
    includeSuspended: search.includeSuspended,
  }),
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
  head: () => ({ meta: [{ title: formatPageTitle("Stats") }] }),
  component: StatsPage,
});

function StatsPage() {
  const stats = Route.useLoaderData();
  const search = Route.useSearch();
  const scope = scopeFromSearch(search);
  const navigate = Route.useNavigate();
  const { overview } = useCollection();

  return (
    <section className="min-w-0 space-y-5">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Stats</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          See what you studied today and explore your study history.
        </p>
      </header>
      <StatsScopeControls
        scope={scope}
        decks={overview?.decks ?? []}
        onScopeChange={(nextScope) =>
          void navigate({
            to: "/app/stats",
            search: (previous) => ({
              ...previous,
              q: undefined,
              deckId: undefined,
              ...searchFromScope(nextScope),
            }),
          })
        }
      />
      {stats.status === "ready" ? (
        <>
          <TodaySummaryPanel currentStudyDay={stats.currentStudyDay} today={stats.today} />
          <CalendarHeatmapPanel
            heatmap={stats.heatmap}
            currentStudyDay={stats.currentStudyDay}
            onYearChange={(heatmapYear) =>
              void navigate({
                to: "/app/stats",
                search: (previous) => ({ ...previous, heatmapYear }),
              })
            }
          />
          <div className="space-y-3">
            <HistoricalStatsWindowControl
              window={search.window ?? defaultHistoricalWindow}
              onChange={(window) =>
                void navigate({
                  to: "/app/stats",
                  search: (previous) => ({ ...previous, window }),
                  resetScroll: false,
                })
              }
            />
            <ReviewHistoryPanel buckets={stats.reviewHistory} />
            <AnswerButtonsPanel counts={stats.answerButtons} />
          </div>
          <CardCountsPanel counts={stats.cardCounts} />
          <FutureDuePanel currentStudyDay={stats.currentStudyDay} futureDue={stats.futureDue} />
          <TrueRetentionPanel retention={stats.trueRetention} />
          <FsrsDistributionsPanel
            distributions={stats.fsrsDistributions}
            includeSuspended={search.includeSuspended === true}
            onIncludeSuspendedChange={(includeSuspended) =>
              navigate({
                search: (previous) => ({
                  ...previous,
                  includeSuspended: includeSuspended ? true : undefined,
                }),
              })
            }
          />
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
