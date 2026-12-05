import type { ReactNode } from "react";
import type { FutureDueBucket } from "../../server/runtime-registry";
import { type FutureDueRange, getFutureDueOffset } from "./future-due-range";

const plotWidth = 800;
const plotHeight = 160;

const series = [
  { key: "overdue", label: "Overdue", color: "text-red-700 dark:text-red-400" },
  { key: "learning", label: "Learning", color: "text-amber-600 dark:text-amber-400" },
  { key: "young", label: "Young", color: "text-sky-600 dark:text-sky-400" },
  { key: "mature", label: "Mature", color: "text-emerald-700 dark:text-emerald-400" },
] as const;

interface FutureDuePlot {
  readonly height: number;
  readonly xForOffset: (offset: number) => number;
}

interface FutureDueChartProps {
  readonly buckets: readonly FutureDueBucket[];
  readonly range: FutureDueRange;
  readonly renderOverlay?: (plot: FutureDuePlot) => ReactNode;
}

export function FutureDueChart({ buckets, range, renderOverlay }: FutureDueChartProps) {
  const visible = [];
  let largestTotal = 0;
  for (const bucket of buckets) {
    const offset = getFutureDueOffset(range, bucket.studyDay);
    if (offset === null) continue;
    visible.push({ bucket, offset });
    largestTotal = Math.max(
      largestTotal,
      bucket.overdue + bucket.learning + bucket.young + bucket.mature,
    );
  }
  const step = plotWidth / (range.lastOffset + 1);
  const barWidth = Math.min(step * 0.8, 26);
  const xForOffset = (offset: number) => (offset + 0.5) * step;
  const heightPerCard = plotHeight / Math.max(1, largestTotal);

  return (
    <figure className="min-w-0 space-y-2">
      <figcaption className="text-sm text-muted-foreground">Cards due by Study Day</figcaption>
      {visible.length === 0 ? (
        <p className="text-sm text-muted-foreground">No Cards due in this horizon.</p>
      ) : (
        <p className="text-xs text-muted-foreground">Scale: 0–{largestTotal} Cards per day</p>
      )}
      <svg
        className="block h-40 w-full border-b border-border"
        viewBox={`0 0 ${plotWidth} ${plotHeight}`}
        preserveAspectRatio="none"
      >
        <title>Cards due by Study Day</title>
        {visible.map(({ bucket, offset }) => {
          const dayLabel = offset === 0 ? "Today" : `Day ${offset}`;
          let y = plotHeight;
          return (
            <g key={bucket.studyDay}>
              {series.map(({ key, label, color }) => {
                const count = bucket[key];
                if (count === 0) return null;
                const height = count * heightPerCard;
                y -= height;
                const segmentLabel = `${dayLabel}: ${count} ${label}`;
                return (
                  // biome-ignore lint/a11y/noInteractiveElementToNoninteractiveRole: A static SVG rect is not interactive.
                  <rect
                    key={key}
                    role="img"
                    aria-label={segmentLabel}
                    className={`fill-current ${color}`}
                    x={xForOffset(offset) - barWidth / 2}
                    y={y}
                    width={barWidth}
                    height={height}
                  >
                    <title>{`${segmentLabel} (${bucket.studyDay})`}</title>
                  </rect>
                );
              })}
            </g>
          );
        })}
        {renderOverlay?.({ height: plotHeight, xForOffset })}
      </svg>
      <div className="flex flex-wrap justify-between gap-1 text-xs text-muted-foreground">
        <span>
          Today · <time dateTime={range.currentStudyDay}>{range.currentStudyDay}</time>
        </span>
        {range.lastOffset > 0 ? (
          <span>
            Day {range.lastOffset} · <time dateTime={range.lastStudyDay}>{range.lastStudyDay}</time>
          </span>
        ) : null}
      </div>
      <ul aria-label="Forecast legend" className="flex flex-wrap gap-x-4 gap-y-1 pt-2 text-sm">
        {series.map(({ key, label, color }) => (
          <li key={key} className="flex items-center gap-1.5">
            <span aria-hidden="true" className={`size-2.5 rounded-sm bg-current ${color}`} />
            {label}
          </li>
        ))}
      </ul>
    </figure>
  );
}
