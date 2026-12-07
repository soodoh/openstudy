import { addStudyDays, getStudyDayStartAt } from "@openstudy/scheduler";
import { useEffect, useMemo, useState } from "react";
import { StatsScopeControls } from "../components/stats/stats-scope-controls";
import { TodaySummaryPanel } from "../components/stats/today-summary-panel";
import type { OfflineReplicaView } from "./replica";
import { readOfflineTodaySummary } from "./today-summary";

/** Today Summary from the local replica; Review history views need the Instance. */
export function OfflineStats({
  replica,
  deckId,
  deckPaths,
  onScopeChange,
}: {
  readonly replica: OfflineReplicaView;
  readonly deckId: string | null;
  readonly deckPaths: ReadonlyMap<string, string>;
  readonly onScopeChange: (deckId: string | null) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const summary = useMemo(
    () => readOfflineTodaySummary(replica, deckId, Math.max(now, Date.now())),
    [replica, deckId, now],
  );
  const studyDay = summary.status === "ready" ? summary.studyDay : undefined;
  const collection = replica.snapshot.collection;
  useEffect(() => {
    if (!studyDay) return;
    // Start the next Study Day from zero at rollover, even without a sync.
    const rollover = getStudyDayStartAt(addStudyDays(studyDay, 1), collection);
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(1, rollover - Date.now()));
    return () => window.clearTimeout(timer);
  }, [collection, studyDay]);
  const decks = useMemo(
    () =>
      [...deckPaths]
        .map(([id, path]) => ({ id, path }))
        .sort((left, right) => left.path.localeCompare(right.path)),
    [deckPaths],
  );

  return (
    <div className="space-y-4">
      <StatsScopeControls
        scope={deckId ? { kind: "deck", deckId } : { kind: "collection" }}
        decks={decks}
        searchAvailable={false}
        onScopeChange={(scope) => {
          if (scope.kind !== "search") onScopeChange(scope.kind === "deck" ? scope.deckId : null);
        }}
      />
      {summary.status === "ready" ? (
        <>
          {summary.baseline === "missing" ? (
            <p role="status">
              Showing only Reviews from this device. Reconnect and sync to include today's Reviews
              from your Instance.
            </p>
          ) : null}
          <TodaySummaryPanel today={summary.today} currentStudyDay={summary.studyDay} />
        </>
      ) : (
        <p role="alert">Deck not found. Choose another Stats scope.</p>
      )}
      <p className="text-sm text-muted-foreground">
        Review history charts and Search stats are available when you reconnect.
      </p>
    </div>
  );
}
