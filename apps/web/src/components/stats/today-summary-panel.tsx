import type { StudyDay } from "@openstudy/domain";
import type { TodaySummary } from "../../server/runtime-registry";

const number = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 1 });

function formatDuration(ms: number): string {
  return `${number.format(ms / 1_000)} s`;
}

export function TodaySummaryPanel({
  today,
  currentStudyDay,
}: {
  readonly today: TodaySummary;
  readonly currentStudyDay: StudyDay;
}) {
  const metrics = [
    {
      label: "Total Reviews",
      value: number.format(today.totalCount),
      testId: "stats-total-reviews",
    },
    { label: "Study time", value: formatDuration(today.durationMs) },
    {
      label: "Average time per Review",
      value: today.averageDurationMs === null ? "—" : formatDuration(today.averageDurationMs),
    },
    { label: "Again", value: number.format(today.againCount) },
    {
      label: "Scheduled pass rate",
      value:
        today.scheduledCount === 0
          ? "—"
          : percent.format(today.scheduledPassCount / today.scheduledCount),
      testId: "stats-scheduled-pass-rate",
    },
    { label: "New Cards studied", value: number.format(today.newCardsCount) },
  ];
  const counts = [
    { label: "Learn", count: today.countsByKind.learn },
    { label: "Review", count: today.countsByKind.review },
    { label: "Relearn", count: today.countsByKind.relearn },
    { label: "Cram", count: today.countsByKind.cram },
  ];

  return (
    <section
      aria-labelledby="today-summary-heading"
      className="min-w-0 space-y-4 rounded-xl border border-border bg-card p-4 sm:p-6"
    >
      <div>
        <h2 id="today-summary-heading" className="text-xl font-semibold">
          Today Summary
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Study Day <time dateTime={currentStudyDay}>{currentStudyDay}</time>
        </p>
      </div>
      {today.totalCount === 0 ? (
        <p className="text-sm text-muted-foreground">No Reviews in this scope today.</p>
      ) : null}
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        {metrics.map(({ label, value, testId }) => (
          <div key={label} className="min-w-0 rounded-lg border border-border p-3">
            <dt className="text-sm text-muted-foreground">{label}</dt>
            <dd
              data-testid={testId}
              className="mt-1 break-words text-xl font-semibold tabular-nums"
            >
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <dl
        aria-label="Reviews by kind"
        className="grid grid-cols-2 gap-3 border-t border-border pt-4 sm:grid-cols-4"
      >
        {counts.map(({ label, count }) => (
          <div key={label}>
            <dt className="text-sm text-muted-foreground">{label}</dt>
            <dd className="font-semibold tabular-nums">{number.format(count)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
