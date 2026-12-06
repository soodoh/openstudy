import type { StudyDay } from "@openstudy/domain";
import { useState } from "react";
import type { ReviewHistoryBucket, ReviewHistorySeries } from "../../server/runtime-registry";

const seriesStyles = {
  learn: { label: "Learn", color: "bg-sky-600 dark:bg-sky-400" },
  young: { label: "Young", color: "bg-emerald-600 dark:bg-emerald-400" },
  mature: { label: "Mature", color: "bg-indigo-600 dark:bg-indigo-400" },
  unknown: { label: "Unknown interval", color: "bg-slate-500 dark:bg-slate-400" },
  relearn: { label: "Relearn", color: "bg-orange-500 dark:bg-orange-400" },
  cram: { label: "Cram", color: "bg-fuchsia-600 dark:bg-fuchsia-400" },
} as const satisfies Record<ReviewHistorySeries, { label: string; color: string }>;
const series = Object.keys(seriesStyles) as ReviewHistorySeries[];
const integer = new Intl.NumberFormat("en");
const seconds = new Intl.NumberFormat("en", { maximumFractionDigits: 3 });
const formatDuration = (ms: number) => `${seconds.format(ms / 1_000)} s`;

function bucketDate({ startDay, endDay }: ReviewHistoryBucket) {
  return startDay === endDay ? startDay : `${startDay} to ${endDay}`;
}

function sumStack(stack: ReviewHistoryBucket["counts"]) {
  return series.reduce((total, key) => total + stack[key], 0);
}

function ReviewHistoryChart({
  buckets,
  measure,
  selectedDay,
  onSelect,
}: {
  readonly buckets: readonly ReviewHistoryBucket[];
  readonly measure: "counts" | "durationMs";
  readonly selectedDay: StudyDay | undefined;
  readonly onSelect: (day: StudyDay) => void;
}) {
  const label = measure === "counts" ? "Review counts" : "Study time";
  const format = measure === "counts" ? (value: number) => integer.format(value) : formatDuration;
  const heights = buckets.map((bucket) => sumStack(bucket[measure]));
  const total = heights.reduce((sum, height) => sum + height, 0);
  const max = heights.reduce((highest, height) => Math.max(highest, height), 0);

  return (
    <div className="min-w-0 space-y-2">
      <h3 className="font-semibold tabular-nums">
        {label}: {format(total)}
      </h3>
      {max > 0 ? (
        <div className="flex items-stretch gap-2">
          <div
            aria-hidden="true"
            className="flex flex-col justify-between text-right text-xs text-muted-foreground tabular-nums"
          >
            <span>{format(max)}</span>
            <span>0</span>
          </div>
          <div dir="rtl" className="min-w-0 flex-1 overflow-x-auto">
            <div dir="ltr" className="flex h-36 w-max min-w-full gap-0.5 border-b border-border">
              {buckets.map((bucket, index) => {
                const height = heights[index] ?? 0;
                const description = `${bucketDate(bucket)}: ${format(height)}`;
                return (
                  <button
                    key={bucket.startDay}
                    type="button"
                    aria-label={description}
                    aria-pressed={selectedDay === bucket.startDay}
                    title={description}
                    tabIndex={height === 0 ? -1 : undefined}
                    className="flex min-w-6 flex-1 items-end rounded-t-sm hover:bg-muted focus-visible:z-10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-pressed:bg-muted"
                    onClick={() => onSelect(bucket.startDay)}
                  >
                    {height > 0 ? (
                      <span
                        aria-hidden="true"
                        className="flex min-h-px w-full flex-col-reverse"
                        style={{ height: `${(height / max) * 100}%` }}
                      >
                        {series.map((key) => (
                          <span
                            key={key}
                            className={seriesStyles[key].color}
                            style={{ height: `${(bucket[measure][key] / height) * 100}%` }}
                          />
                        ))}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function ReviewHistoryPanel({
  buckets,
}: {
  readonly buckets: readonly ReviewHistoryBucket[];
}) {
  const [selectedDay, setSelectedDay] = useState<StudyDay>();
  const latest = buckets.findLast((bucket) => sumStack(bucket.counts) > 0);
  const selected = latest
    ? (buckets.find((bucket) => bucket.startDay === selectedDay) ?? latest)
    : undefined;
  const first = buckets[0];
  const last = buckets.at(-1);

  return (
    <section
      aria-labelledby="review-history-heading"
      className="min-w-0 space-y-4 rounded-xl border border-border bg-card p-4 sm:p-6"
    >
      <div>
        <h2 id="review-history-heading" className="text-xl font-semibold">
          Review Counts and Time
        </h2>
        {first && last ? (
          <p className="mt-1 text-sm text-muted-foreground">
            Study Days <time dateTime={first.startDay}>{first.startDay}</time> to{" "}
            <time dateTime={last.endDay}>{last.endDay}</time>
          </p>
        ) : null}
      </div>
      {latest ? (
        <ul aria-label="Review categories" className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
          {series.map((key) => (
            <li key={key} className="flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className={`size-2.5 rounded-sm ${seriesStyles[key].color}`}
              />
              {seriesStyles[key].label}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No Reviews in this scope and window.</p>
      )}
      {latest ? (
        <p className="text-xs text-muted-foreground">
          Select a bar for details. Scroll the charts to see earlier Study Days.
        </p>
      ) : null}
      <ReviewHistoryChart
        buckets={buckets}
        measure="counts"
        selectedDay={selected?.startDay}
        onSelect={setSelectedDay}
      />
      <ReviewHistoryChart
        buckets={buckets}
        measure="durationMs"
        selectedDay={selected?.startDay}
        onSelect={setSelectedDay}
      />
      {selected ? (
        <section
          aria-labelledby="review-history-bucket-heading"
          aria-live="polite"
          className="space-y-1 border-t border-border pt-3 text-sm"
        >
          <h3 id="review-history-bucket-heading" className="font-semibold">
            Bucket details
          </h3>
          <p className="text-muted-foreground">{bucketDate(selected)}</p>
          <table className="w-full text-left tabular-nums">
            <thead>
              <tr>
                <th scope="col">Category</th>
                <th scope="col" className="text-right">
                  Reviews
                </th>
                <th scope="col" className="text-right">
                  Study time
                </th>
              </tr>
            </thead>
            <tbody>
              {series.map((key) => (
                <tr key={key}>
                  <th scope="row" className="font-normal">
                    {seriesStyles[key].label}
                  </th>
                  <td className="text-right">{integer.format(selected.counts[key])}</td>
                  <td className="text-right">{formatDuration(selected.durationMs[key])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}
    </section>
  );
}
