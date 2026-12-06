import type { StudyDay } from "@openstudy/domain";
import { compareStudyDays } from "@openstudy/scheduler";
import { useState } from "react";
import type { FutureDue } from "../../server/runtime-registry";
import { FutureDueChart } from "./future-due-chart";
import {
  FutureDueExamDeadlineMarkers,
  FutureDueExamDeadlineSummary,
} from "./future-due-exam-deadlines";
import { FUTURE_DUE_HORIZONS, getFutureDueRange } from "./future-due-range";

const number = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });

interface FutureDuePanelProps {
  readonly currentStudyDay: StudyDay;
  readonly futureDue: FutureDue;
}

export function FutureDuePanel({ currentStudyDay, futureDue }: FutureDuePanelProps) {
  const [horizon, setHorizon] = useState<(typeof FUTURE_DUE_HORIZONS)[number]>(
    FUTURE_DUE_HORIZONS[0],
  );
  const lastDueDay = futureDue.buckets.at(-1)?.studyDay ?? currentStudyDay;
  const lastDeadlineDay = futureDue.examDeadlines.at(-1)?.targetDate ?? currentStudyDay;
  const range = getFutureDueRange(
    currentStudyDay,
    horizon,
    compareStudyDays(lastDueDay, lastDeadlineDay) > 0 ? lastDueDay : lastDeadlineDay,
  );
  const visibleDeadlines = futureDue.examDeadlines.filter(
    ({ daysUntilTarget }) => daysUntilTarget <= range.lastOffset,
  );

  return (
    <section
      aria-labelledby="future-due-heading"
      className="min-w-0 space-y-4 rounded-xl border border-border bg-card p-4 sm:p-6"
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="future-due-heading" className="text-xl font-semibold">
            Future Due Forecast
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">Cards on their current schedule.</p>
        </div>
        <div>
          <label htmlFor="future-due-horizon" className="mb-1 block text-sm font-medium">
            Forecast horizon
          </label>
          <select
            id="future-due-horizon"
            className="h-10 w-full rounded-md border border-input bg-background px-3 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            value={horizon.value}
            onChange={(event) => {
              const value = event.currentTarget.value;
              const next = FUTURE_DUE_HORIZONS.find((option) => option.value === value);
              if (next) setHorizon(next);
            }}
          >
            {FUTURE_DUE_HORIZONS.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </div>
      <FutureDueChart
        buckets={futureDue.buckets}
        range={range}
        renderOverlay={(plot) => (
          <FutureDueExamDeadlineMarkers deadlines={visibleDeadlines} {...plot} />
        )}
      />
      <FutureDueExamDeadlineSummary deadlines={visibleDeadlines} />
      <dl className="border-t border-border pt-3">
        <dt className="text-sm text-muted-foreground">Average daily review load</dt>
        <dd className="font-semibold tabular-nums">
          {number.format(futureDue.averageDailyReviewLoad)} reviews/day
        </dd>
      </dl>
    </section>
  );
}
