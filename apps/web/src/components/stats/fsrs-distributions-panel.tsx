import { useOptimistic, useTransition } from "react";
import type { FsrsDistributions, FsrsHistogramBin } from "../../server/runtime-registry";

const number = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 1 });

function formatDays(value: number | null): string {
  return value === null ? "—" : `${number.format(value)} ${value === 1 ? "day" : "days"}`;
}

function Histogram({
  title,
  bins,
  format = number.format,
  metrics,
}: {
  readonly title: string;
  readonly bins: readonly FsrsHistogramBin[];
  readonly format?: (value: number) => string;
  readonly metrics: readonly { readonly label: string; readonly value: string }[];
}) {
  const maxCount = Math.max(1, ...bins.map(({ count }) => count));
  return (
    <div className="min-w-0 space-y-3 rounded-lg border border-border p-3">
      <h3 className="font-semibold">{title}</h3>
      <dl className="space-y-1 border-b border-border pb-3 text-sm">
        {metrics.map(({ label, value }) => (
          <div key={label} className="flex flex-wrap justify-between gap-x-2">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <dl aria-label={`${title}: Cards per range`} className="space-y-1 text-xs tabular-nums">
        {bins.map(({ lowerBound, upperBound, count }, index) => (
          <div
            key={lowerBound}
            className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-2"
          >
            <dt className="text-muted-foreground">
              {upperBound === null
                ? `≥${format(lowerBound)}`
                : `${format(lowerBound)}–${index === bins.length - 1 ? "" : "<"}${format(upperBound)}`}
            </dt>
            <dd className="flex items-center gap-2">
              <div aria-hidden="true" className="h-2 min-w-0 flex-1 rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary"
                  style={{ width: `${(count / maxCount) * 100}%` }}
                />
              </div>
              <span>{number.format(count)}</span>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function FsrsDistributionsPanel({
  distributions,
  includeSuspended,
  onIncludeSuspendedChange,
}: {
  readonly distributions: FsrsDistributions;
  readonly includeSuspended: boolean;
  readonly onIncludeSuspendedChange: (includeSuspended: boolean) => Promise<void>;
}) {
  const [isPending, startTransition] = useTransition();
  const [checked, setChecked] = useOptimistic(includeSuspended);
  const {
    initializedCount,
    awaitingInitializationCount,
    meanStability,
    medianStability,
    meanDifficulty,
    averageRetrievability,
    estimatedTotalKnowledge,
    stabilityBins,
    difficultyBins,
    retrievabilityBins,
  } = distributions;

  return (
    <section
      aria-labelledby="fsrs-distributions-heading"
      aria-busy={isPending}
      className="min-w-0 space-y-4 rounded-xl border border-border bg-card p-4 sm:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h2 id="fsrs-distributions-heading" className="text-xl font-semibold">
          FSRS Memory Distributions
        </h2>
        <label className="inline-flex min-h-10 items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={checked}
            onChange={(event) => {
              const nextChecked = event.currentTarget.checked;
              startTransition(async () => {
                setChecked(nextChecked);
                await onIncludeSuspendedChange(nextChecked);
              });
            }}
          />
          Include suspended
        </label>
      </div>
      <div className="text-sm text-muted-foreground">
        <p role="status">
          {number.format(initializedCount)} {initializedCount === 1 ? "Card" : "Cards"} with
          initialized memory
        </p>
        {awaitingInitializationCount > 0 ? (
          <p>
            {number.format(awaitingInitializationCount)}{" "}
            {awaitingInitializationCount === 1 ? "Card" : "Cards"} awaiting FSRS initialization
          </p>
        ) : null}
      </div>
      {initializedCount === 0 ? (
        <p className="text-sm text-muted-foreground">
          No Cards with initialized FSRS memory in this scope.
        </p>
      ) : (
        <div className="grid gap-3 lg:grid-cols-3 lg:items-start">
          <Histogram
            title="Stability (days)"
            bins={stabilityBins}
            metrics={[
              { label: "Median", value: formatDays(medianStability) },
              { label: "Mean", value: formatDays(meanStability) },
            ]}
          />
          <Histogram
            title="Difficulty (1–10)"
            bins={difficultyBins}
            metrics={[
              {
                label: "Mean",
                value: meanDifficulty === null ? "—" : number.format(meanDifficulty),
              },
            ]}
          />
          <Histogram
            title="Retrievability"
            bins={retrievabilityBins}
            format={percent.format}
            metrics={[
              {
                label: "Average Retrievability",
                value: averageRetrievability === null ? "—" : percent.format(averageRetrievability),
              },
              { label: "Estimated Total Knowledge", value: number.format(estimatedTotalKnowledge) },
            ]}
          />
        </div>
      )}
    </section>
  );
}
