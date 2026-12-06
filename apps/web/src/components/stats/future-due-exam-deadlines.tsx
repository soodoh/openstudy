import type { FutureDue } from "../../server/runtime-registry";

interface ExamDeadlinesProps {
  readonly deadlines: FutureDue["examDeadlines"];
}

interface ExamDeadlineMarkersProps extends ExamDeadlinesProps {
  readonly height: number;
  readonly xForOffset: (offset: number) => number;
}

export function FutureDueExamDeadlineMarkers({
  deadlines,
  height,
  xForOffset,
}: ExamDeadlineMarkersProps) {
  return deadlines.map(({ sourceDeckId, deckPath, targetDate, daysUntilTarget }) => {
    const x = xForOffset(daysUntilTarget);
    const label = `Exam Deadline: ${deckPath} (${targetDate})`;
    return (
      // biome-ignore lint/a11y/noInteractiveElementToNoninteractiveRole: A static SVG marker is not interactive.
      <g
        key={sourceDeckId}
        role="img"
        aria-label={label}
        className="text-violet-700 dark:text-violet-300"
      >
        <title>{label}</title>
        <line
          x1={x}
          x2={x}
          y1={0}
          y2={height}
          stroke="currentColor"
          strokeWidth={2}
          strokeDasharray="5 4"
          vectorEffect="non-scaling-stroke"
        />
        <circle cx={x} cy={4} r={4} fill="currentColor" />
      </g>
    );
  });
}

export function FutureDueExamDeadlineSummary({ deadlines }: ExamDeadlinesProps) {
  if (deadlines.length === 0) return null;

  return (
    <section aria-labelledby="future-due-exam-deadlines-heading" className="space-y-2">
      <h3 id="future-due-exam-deadlines-heading" className="font-semibold">
        Exam Deadlines
      </h3>
      <p className="text-sm text-muted-foreground">
        Dashed lines mark target dates on the forecast.
      </p>
      <ul className="grid gap-2 sm:grid-cols-2">
        {deadlines.map((deadline) => (
          <li
            key={deadline.sourceDeckId}
            className="min-w-0 space-y-1 rounded-md border border-border p-3"
          >
            <h4 className="break-words font-medium">{deadline.deckPath}</h4>
            <p className="flex flex-wrap gap-x-2 text-sm text-muted-foreground">
              <time dateTime={deadline.targetDate}>{deadline.targetDate}</time>
              <span>
                {deadline.daysUntilTarget} Study {deadline.daysUntilTarget === 1 ? "Day" : "Days"}{" "}
                remaining
              </span>
            </p>
            <p className="flex flex-wrap gap-x-3 text-sm tabular-nums">
              <span>{deadline.newCount} New</span>
              <span>{deadline.overdueCount} Overdue</span>
              <span>{deadline.scheduledCount} Scheduled</span>
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
