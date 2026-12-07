import type { CollectionSnapshot } from "@openstudy/domain";
import { addStudyDays, getStudyDayStartAt } from "@openstudy/scheduler";
import { useEffect, useMemo, useState } from "react";
import { CardCountsPanel } from "../components/stats/card-counts-panel";
import { FsrsDistributionsPanel } from "../components/stats/fsrs-distributions-panel";
import { FutureDuePanel } from "../components/stats/future-due-panel";
import { StatsScopeControls } from "../components/stats/stats-scope-controls";
import { TodaySummaryPanel } from "../components/stats/today-summary-panel";
import type { OfflineReplicaView } from "./replica";
import { readOfflineCardStats } from "./stats-state";
import { readOfflineTodaySummary } from "./today-summary";

export function offlineStatsPath(deckId: string | undefined, includeSuspended: boolean) {
  const params = new URLSearchParams();
  if (deckId) params.set("deckId", deckId);
  if (includeSuspended) params.set("includeSuspended", "true");
  const query = params.toString();
  return query ? `/app/stats?${query}` : "/app/stats";
}

/** History-dependent Stats need lifetime Reviews, which the replica never downloads. */
function OnlineOnlyStats() {
  return (
    <section
      aria-labelledby="offline-review-history-stats"
      className="space-y-1 rounded-xl border border-border bg-card p-4 text-sm"
    >
      <h2 id="offline-review-history-stats" className="font-semibold">
        Review history stats
      </h2>
      <p className="text-muted-foreground">
        Calendar Heatmap, Review History, Answer Buttons, and True Retention use Review history from
        your Instance and are available online only. Reconnect to see them.
      </p>
    </section>
  );
}

export function OfflineStats({
  replica,
  snapshot,
  deckId,
  includeSuspended,
  deckPaths,
  onNavigate,
}: {
  /** The canonical replica and ledger, for today's Reviews relative to its baseline. */
  readonly replica: OfflineReplicaView;
  /** The replica with Pending Changes applied. */
  readonly snapshot: CollectionSnapshot;
  readonly deckId?: string;
  readonly includeSuspended: boolean;
  readonly deckPaths: ReadonlyMap<string, string>;
  readonly onNavigate: (path: string) => void;
}) {
  const [now, setNow] = useState(Date.now);
  const { currentStudyDay, stats } = useMemo(
    () =>
      readOfflineCardStats(
        snapshot,
        deckId ? { kind: "deck", deckId } : { kind: "collection" },
        // The tick re-evaluates burial and due timing at Study Day rollover.
        Math.max(now, Date.now()),
        includeSuspended,
      ),
    [snapshot, deckId, includeSuspended, now],
  );
  const today = useMemo(
    () => readOfflineTodaySummary(replica, deckId ?? null, Math.max(now, Date.now())),
    [replica, deckId, now],
  );
  const { collection } = snapshot;
  useEffect(() => {
    const rollover = getStudyDayStartAt(addStudyDays(currentStudyDay, 1), collection);
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(1, rollover - Date.now()));
    return () => window.clearTimeout(timer);
  }, [collection, currentStudyDay]);
  const decks = useMemo(() => [...deckPaths].map(([id, path]) => ({ id, path })), [deckPaths]);

  return (
    <section className="min-w-0 space-y-5">
      <p className="text-sm text-muted-foreground">
        Calculated on this device for Study Day {currentStudyDay}, including changes not yet synced.
      </p>
      <StatsScopeControls
        scope={deckId ? { kind: "deck", deckId } : { kind: "collection" }}
        decks={decks}
        searchAvailable={false}
        onScopeChange={(scope) =>
          onNavigate(
            offlineStatsPath(scope.kind === "deck" ? scope.deckId : undefined, includeSuspended),
          )
        }
      />
      {stats.status === "ready" && today.status === "ready" ? (
        <>
          {today.baseline === "missing" ? (
            <p role="status" className="text-sm">
              Today Summary shows only Reviews from this device. Reconnect and sync to include
              today&apos;s Reviews from your Instance.
            </p>
          ) : null}
          <TodaySummaryPanel today={today.today} currentStudyDay={today.studyDay} />
          <OnlineOnlyStats />
          <CardCountsPanel counts={stats.cardCounts} />
          <FutureDuePanel currentStudyDay={currentStudyDay} futureDue={stats.futureDue} />
          <FsrsDistributionsPanel
            distributions={stats.fsrsDistributions}
            includeSuspended={includeSuspended}
            onIncludeSuspendedChange={async (value) => onNavigate(offlineStatsPath(deckId, value))}
          />
        </>
      ) : (
        <p role="alert" className="rounded-lg border border-border bg-card p-4 text-sm">
          Deck not found. Choose another Stats scope.
        </p>
      )}
    </section>
  );
}
