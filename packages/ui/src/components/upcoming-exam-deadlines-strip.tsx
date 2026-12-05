import type { ExamDeadline, StudyDay } from "@openstudy/domain";
import { useState } from "react";
import { Button } from "./button";
import { AlertTriangleIcon, CalendarIcon, ChevronDownIcon, ChevronRightIcon } from "./icons";

export interface UpcomingExamDeadlineItem {
  readonly deckId: string;
  readonly deckName: string;
  readonly deckPath: string;
  readonly examDeadline: ExamDeadline;
  readonly daysUntilTarget: number;
  readonly marginDate: StudyDay;
  readonly paceDays: number;
  readonly remainingNewCount: number;
  readonly remainingDueCount: number;
  readonly backlogCount: number;
  readonly requiredDailyPace: number;
  readonly requiredNewPerDay: number;
  readonly effectiveNewPerDay: number;
  readonly lowNewPerDayWarning: boolean;
  readonly todayDueTotal: number;
}

export interface UpcomingExamDeadlinesStripProps {
  readonly deadlines: readonly UpcomingExamDeadlineItem[];
  readonly defaultCollapsed?: boolean;
  readonly onStudyDeck: (deckId: string) => void;
  readonly onManageDeadline?: (deckId: string) => void;
}

export function formatCountdownLabel(daysUntilTarget: number): string {
  if (daysUntilTarget <= 0) {
    return "Passed";
  }
  if (daysUntilTarget === 1) {
    return "Tomorrow";
  }
  return `${daysUntilTarget}d left`;
}

export function UpcomingExamDeadlinesStrip({
  deadlines,
  defaultCollapsed = false,
  onStudyDeck,
  onManageDeadline,
}: UpcomingExamDeadlinesStripProps) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed);

  if (deadlines.length === 0) {
    return null;
  }

  return (
    <section
      aria-labelledby="upcoming-exam-deadlines-heading"
      data-testid="upcoming-exam-deadlines-strip"
      className="rounded-xl border border-border bg-card text-card-foreground shadow-xs"
    >
      <div className="flex items-center justify-between gap-2 px-4 py-3">
        <button
          type="button"
          aria-expanded={!collapsed}
          data-testid="exam-deadlines-strip-toggle"
          onClick={() => setCollapsed((prev) => !prev)}
          className="flex min-h-11 flex-1 items-center gap-2 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {collapsed ? (
            <ChevronRightIcon className="h-4 w-4 text-muted-foreground" />
          ) : (
            <ChevronDownIcon className="h-4 w-4 text-muted-foreground" />
          )}
          <CalendarIcon className="h-4 w-4 text-primary" />
          <h2 id="upcoming-exam-deadlines-heading" className="text-sm font-semibold tracking-tight">
            Upcoming Exam Deadlines
          </h2>
          <span className="rounded-full bg-secondary px-2 py-0.5 font-mono text-xs font-medium text-secondary-foreground">
            {deadlines.length}
          </span>
        </button>
      </div>

      {!collapsed ? (
        <div
          data-testid="upcoming-exam-deadlines-list"
          className="grid grid-cols-1 gap-3 border-t border-border p-4 md:grid-cols-2"
        >
          {deadlines.map((item) => (
            <article
              key={item.deckId}
              data-testid={`exam-deadline-card-${item.deckId}`}
              className="flex flex-col justify-between gap-3 rounded-lg border border-border bg-background/60 p-3.5"
            >
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3
                      className="truncate text-sm font-semibold text-foreground"
                      title={item.deckPath}
                    >
                      {item.deckPath}
                    </h3>
                    <p className="mt-0.5 font-mono text-xs text-muted-foreground">
                      Exam {item.examDeadline.targetDate} · margin {item.marginDate}
                    </p>
                  </div>
                  <span
                    data-testid={`exam-deadline-countdown-${item.deckId}`}
                    className="shrink-0 rounded-full bg-primary/10 px-2.5 py-0.5 font-mono text-xs font-semibold text-primary"
                  >
                    {formatCountdownLabel(item.daysUntilTarget)}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  <span data-testid={`exam-deadline-backlog-${item.deckId}`}>
                    <span className="font-semibold text-foreground">{item.backlogCount}</span> Due +
                    New ({item.remainingDueCount} due · {item.remainingNewCount} new)
                  </span>
                  <span data-testid={`exam-deadline-pace-${item.deckId}`}>
                    Pace:{" "}
                    <span className="font-semibold text-foreground">
                      {item.requiredDailyPace}/day
                    </span>
                  </span>
                </div>

                {item.lowNewPerDayWarning ? (
                  <div
                    role="status"
                    data-testid={`exam-deadline-low-new-warning-${item.deckId}`}
                    className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-700 dark:text-amber-300"
                  >
                    <AlertTriangleIcon className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      Low new/day limit ({item.effectiveNewPerDay}/day &lt; {item.requiredNewPerDay}
                      /day needed)
                    </span>
                  </div>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                {onManageDeadline ? (
                  <button
                    type="button"
                    onClick={() => onManageDeadline(item.deckId)}
                    className="min-h-11 rounded-md px-2.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    Edit deadline
                  </button>
                ) : (
                  <span />
                )}
                <Button
                  type="button"
                  size="sm"
                  className="min-h-11 px-4"
                  data-testid={`exam-deadline-study-${item.deckId}`}
                  onClick={() => onStudyDeck(item.deckId)}
                >
                  Study
                </Button>
              </div>
            </article>
          ))}
        </div>
      ) : null}
    </section>
  );
}
