import {
  type CardQueueState,
  RATING_LABELS,
  type ReviewKind,
  type ReviewRating,
  type SchedulingState,
  type StudyDay,
} from "@openstudy/domain";
import { cn } from "../lib/utils";
import { ScrollRegion } from "./scroll-region";

export interface CardInfoReviewRow {
  readonly id: string;
  readonly reviewedAt: number;
  readonly studyDay: StudyDay;
  readonly kind: ReviewKind;
  readonly rating: ReviewRating | null;
  readonly durationMs: number;
  readonly cardStateBefore: CardQueueState | null;
  readonly scheduledDaysBefore: number | null;
  readonly elapsedDays: number | null;
  readonly undoneAt: number | null;
  readonly attemptId: string | null;
}

export interface CardInfoDetails {
  readonly cardId: string;
  readonly noteId: string;
  readonly homeDeckPath: string;
  readonly noteTypeName: string;
  readonly templateName: string;
  readonly tags: readonly string[];
  readonly scheduling: SchedulingState;
  readonly retrievability: number | null;
  readonly createdAt: number;
  readonly reviews: readonly CardInfoReviewRow[];
}

export interface CardSchedulingInfoPanelProps {
  readonly info: CardInfoDetails;
  readonly compact?: boolean;
  readonly headingPrefix?: string;
}

const STATE_LABELS: Readonly<Record<CardQueueState, string>> = {
  new: "New",
  learning: "Learning",
  review: "Review",
  relearning: "Relearning",
};

function formatDurationSeconds(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return "0.0s";
  }
  return `${(ms / 1_000).toFixed(1)}s`;
}

function formatDueSummary(scheduling: SchedulingState): string {
  if (scheduling.state === "new") {
    return "New";
  }
  if (scheduling.dueDay !== null) {
    return scheduling.dueDay;
  }
  if (scheduling.dueAt !== null && Number.isFinite(scheduling.dueAt)) {
    return `${new Date(scheduling.dueAt).toISOString().slice(0, 16).replace("T", " ")} UTC`;
  }
  return "—";
}

function formatIntervalDays(days: number | null): string {
  if (days === null || !Number.isFinite(days)) {
    return "—";
  }
  if (days < 1) {
    return "<1d";
  }
  return `${Math.round(days)}d`;
}

/**
 * Shared FSRS Scheduling State + Review History panel used by both `CardInfoDialog`
 * and the 3-pane Collection Browser Inspector.
 */
export function CardSchedulingInfoPanel({
  info,
  compact = false,
  headingPrefix = "card-info",
}: CardSchedulingInfoPanelProps) {
  return (
    <div className="space-y-5">
      {/* Metadata summary */}
      <dl
        className={cn(
          "grid grid-cols-1 gap-3 rounded-xl border border-border bg-background/60 p-4 text-sm",
          !compact && "sm:grid-cols-2",
        )}
      >
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Home Deck
          </dt>
          <dd data-testid="card-info-home-deck" className="mt-0.5 font-medium">
            {info.homeDeckPath}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Note Type
          </dt>
          <dd data-testid="card-info-note-type" className="mt-0.5 font-medium">
            {info.noteTypeName}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Card Template
          </dt>
          <dd data-testid="card-info-template" className="mt-0.5 font-medium">
            {info.templateName}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Tags
          </dt>
          <dd data-testid="card-info-tags" className="mt-1 flex flex-wrap gap-1.5">
            {info.tags.length > 0 ? (
              info.tags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center rounded-md bg-secondary px-2 py-0.5 font-mono text-xs text-secondary-foreground"
                >
                  {tag}
                </span>
              ))
            ) : (
              <span className="text-muted-foreground">None</span>
            )}
          </dd>
        </div>
      </dl>

      {/* Scheduling State */}
      <section aria-labelledby={`${headingPrefix}-scheduling-heading`} className="space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <h3
            id={`${headingPrefix}-scheduling-heading`}
            className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"
          >
            Scheduling State
          </h3>
          {info.scheduling.suspended ? (
            <span className="rounded-full bg-destructive/15 px-2 py-0.5 text-xs font-medium text-destructive-text">
              Suspended
            </span>
          ) : null}
          {info.scheduling.buriedUntilDay ? (
            <span className="rounded-full bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground">
              Buried ({info.scheduling.buryKind ?? "manual"} until {info.scheduling.buriedUntilDay})
            </span>
          ) : null}
          {info.scheduling.filteredDeckId ? (
            <span className="rounded-full bg-primary/15 px-2 py-0.5 text-xs font-medium text-primary">
              Filtered
            </span>
          ) : null}
        </div>

        <dl
          className={cn(
            "grid grid-cols-2 gap-3 rounded-xl border border-border bg-background/60 p-4 text-sm",
            !compact && "sm:grid-cols-4",
          )}
        >
          <div>
            <dt className="text-xs text-muted-foreground">State</dt>
            <dd data-testid="card-info-state" className="mt-0.5 font-semibold">
              {STATE_LABELS[info.scheduling.state]}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Due</dt>
            <dd data-testid="card-info-due" className="mt-0.5 font-mono text-xs font-medium">
              {formatDueSummary(info.scheduling)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Interval</dt>
            <dd className="mt-0.5 font-mono font-medium">
              {formatIntervalDays(info.scheduling.scheduledDays)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Reps / Lapses</dt>
            <dd data-testid="card-info-reps-lapses" className="mt-0.5 font-mono font-medium">
              {info.scheduling.reps} / {info.scheduling.lapses}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Stability (S)</dt>
            <dd className="mt-0.5 font-mono font-medium">
              {info.scheduling.stability !== null
                ? `${info.scheduling.stability.toFixed(2)}d`
                : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Difficulty (D)</dt>
            <dd className="mt-0.5 font-mono font-medium">
              {info.scheduling.difficulty !== null ? info.scheduling.difficulty.toFixed(2) : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Retrievability (R)</dt>
            <dd className="mt-0.5 font-mono font-medium">
              {info.retrievability !== null ? `${Math.round(info.retrievability * 100)}%` : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Last Study Day</dt>
            <dd className="mt-0.5 font-mono text-xs font-medium">
              {info.scheduling.lastReviewStudyDay ?? "—"}
            </dd>
          </div>
        </dl>
      </section>

      {/* Review History */}
      <section aria-labelledby={`${headingPrefix}-history-heading`} className="space-y-2.5">
        <h3
          id={`${headingPrefix}-history-heading`}
          className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"
        >
          Review History ({info.reviews.length})
        </h3>

        {info.reviews.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border px-4 py-5 text-center text-sm text-muted-foreground">
            No Reviews recorded for this Card yet.
          </p>
        ) : (
          <ScrollRegion
            aria-labelledby={`${headingPrefix}-history-heading`}
            className="rounded-xl border border-border"
          >
            <table className="w-full border-collapse text-left text-xs">
              <thead className="border-b border-border bg-muted/50 text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">Study Day</th>
                  <th className="px-3 py-2 font-medium">Rating</th>
                  <th className="px-3 py-2 font-medium">Kind</th>
                  <th className="px-3 py-2 font-medium">Duration</th>
                  <th className="px-3 py-2 font-medium">Interval</th>
                  <th className="px-3 py-2 font-medium">Flags</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border" data-testid="card-info-review-rows">
                {info.reviews.map((row) => {
                  const isUndone = row.undoneAt !== null;
                  return (
                    <tr
                      key={row.id}
                      data-undone={isUndone ? "true" : "false"}
                      className={cn(
                        "transition-colors",
                        isUndone && "bg-muted/30 text-muted-foreground line-through",
                      )}
                    >
                      <td className="px-3 py-2 font-mono">{row.studyDay}</td>
                      <td className="px-3 py-2 font-medium">
                        {row.rating ? RATING_LABELS[row.rating] : "—"}
                      </td>
                      <td className="px-3 py-2 capitalize">{row.kind}</td>
                      <td className="px-3 py-2 font-mono">
                        {formatDurationSeconds(row.durationMs)}
                      </td>
                      <td className="px-3 py-2 font-mono">
                        {formatIntervalDays(row.scheduledDaysBefore)}
                      </td>
                      <td className="px-3 py-2">
                        <span className="inline-flex flex-wrap gap-1 no-underline">
                          {isUndone ? (
                            <span className="inline-block rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-semibold text-amber-700 no-underline dark:text-amber-300">
                              Undone
                            </span>
                          ) : null}
                          {row.kind === "manual" ? (
                            <span className="inline-block rounded bg-secondary px-1.5 py-0.5 text-[11px] font-medium text-secondary-foreground no-underline">
                              Manual
                            </span>
                          ) : null}
                          {row.kind === "cram" ? (
                            <span className="inline-block rounded bg-secondary px-1.5 py-0.5 text-[11px] font-medium text-secondary-foreground no-underline">
                              Cram
                            </span>
                          ) : null}
                          {row.kind === "rescheduled" ? (
                            <span className="inline-block rounded bg-blue-500/15 px-1.5 py-0.5 text-[11px] font-medium text-blue-700 no-underline dark:text-blue-300">
                              Rescheduled
                            </span>
                          ) : null}
                          {row.attemptId ? (
                            <span className="inline-block rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary no-underline">
                              Type-in
                            </span>
                          ) : null}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </ScrollRegion>
        )}
      </section>
    </div>
  );
}
