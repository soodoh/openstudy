import {
  activeDeckTodayLimits,
  type DeckOverrides,
  type DeckPreset,
  type ExamDeadline,
  type StudyDay,
} from "@openstudy/domain";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { cn } from "../lib/utils";
import { Button } from "./button";
import { ExamDeadlineDialog, type ExamDeadlineInheritedInfo } from "./exam-deadline-dialog";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CalendarIcon,
  CheckCircleIcon,
  PlusIcon,
  UndoIcon,
} from "./icons";
import { formatCountdownLabel } from "./upcoming-exam-deadlines-strip";

export interface DeckOverviewExamDeadlineStatus {
  readonly deckId: string;
  readonly examDeadline: ExamDeadline;
  readonly sourceDeckId: string;
  readonly sourceDeckPath: string;
  readonly isInherited: boolean;
  readonly isActiveFuture: boolean;
  readonly daysUntilTarget: number;
  readonly marginDate: StudyDay;
  readonly daysUntilMargin: number;
  readonly paceDays: number;
  readonly remainingNewCount: number;
  readonly remainingDueCount: number;
  readonly backlogCount: number;
  readonly requiredDailyPace: number;
  readonly requiredNewPerDay: number;
  readonly effectiveNewPerDay: number;
  readonly lowNewPerDayWarning: boolean;
}

export interface DeckOverviewTarget {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly isDefault?: boolean;
  readonly presetId: string;
  readonly overrides: DeckOverrides;
  readonly counts: {
    readonly newCount: number;
    readonly learnCount: number;
    readonly dueCount: number;
    readonly totalCards: number;
  };
  readonly buriedCount: number;
  readonly examDeadlineStatus: DeckOverviewExamDeadlineStatus | null;
  readonly inheritedExamDeadline: ExamDeadlineInheritedInfo | null;
}

export interface DeckOverviewScreenProps {
  readonly deck: DeckOverviewTarget;
  readonly preset: DeckPreset | null;
  readonly currentStudyDay: StudyDay;
  readonly busy?: boolean;
  readonly statusMessage?: string | null;
  readonly errorMessage?: string | null;
  readonly topUndoLabel?: string | null;
  /** Extension seam for ticket #56 Custom Study CTA/dialog trigger. */
  readonly customStudySlot?: ReactNode;
  readonly onStudyNow: () => void;
  readonly onBackToDecks: () => void;
  readonly onAddNote?: () => void;
  readonly onUndo?: () => Promise<void> | void;
  readonly onUnburySubtree?: () => Promise<void> | void;
  readonly onSaveTodayLimits?: (input: {
    readonly newPerDay: number | null;
    readonly reviewsPerDay: number | null;
  }) => Promise<void> | void;
  readonly onClearTodayLimits?: () => Promise<void> | void;
  readonly onSaveExamDeadline?: (examDeadline: ExamDeadline | null) => Promise<void> | void;
  readonly onDismissStatus?: () => void;
}

function deriveTodayLimitsInputs(
  overrides: DeckOverrides,
  currentStudyDay: StudyDay,
): {
  readonly hasTodayOverride: boolean;
  readonly newPerDay: string;
  readonly reviewsPerDay: string;
} {
  const limits = activeDeckTodayLimits(overrides, currentStudyDay);
  if (limits) {
    return {
      hasTodayOverride: true,
      newPerDay:
        limits.newPerDay !== undefined && limits.newPerDay !== null ? String(limits.newPerDay) : "",
      reviewsPerDay:
        limits.reviewsPerDay !== undefined && limits.reviewsPerDay !== null
          ? String(limits.reviewsPerDay)
          : "",
    };
  }
  return {
    hasTodayOverride: false,
    newPerDay: "",
    reviewsPerDay: "",
  };
}

export function DeckOverviewScreen({
  deck,
  preset,
  currentStudyDay,
  busy = false,
  statusMessage,
  errorMessage,
  topUndoLabel,
  customStudySlot,
  onStudyNow,
  onBackToDecks,
  onAddNote,
  onUndo,
  onUnburySubtree,
  onSaveTodayLimits,
  onClearTodayLimits,
  onSaveExamDeadline,
  onDismissStatus,
}: DeckOverviewScreenProps) {
  const derivedLimits = deriveTodayLimitsInputs(deck.overrides, currentStudyDay);
  const [newLimitInput, setNewLimitInput] = useState(derivedLimits.newPerDay);
  const [reviewsLimitInput, setReviewsLimitInput] = useState(derivedLimits.reviewsPerDay);
  const [limitsError, setLimitsError] = useState<string | null>(null);
  const [savingLimits, setSavingLimits] = useState(false);
  const [unburying, setUnburying] = useState(false);
  const [examDialogOpen, setExamDialogOpen] = useState(false);

  const prevLimitsSyncRef = useRef({
    deckId: deck.id,
    studyDay: currentStudyDay,
    newPerDay: derivedLimits.newPerDay,
    reviewsPerDay: derivedLimits.reviewsPerDay,
  });

  useEffect(() => {
    const prev = prevLimitsSyncRef.current;
    const switchedDeckOrDay = prev.deckId !== deck.id || prev.studyDay !== currentStudyDay;
    if (switchedDeckOrDay) {
      setLimitsError(null);
      setNewLimitInput(derivedLimits.newPerDay);
      setReviewsLimitInput(derivedLimits.reviewsPerDay);
    } else {
      if (prev.newPerDay !== derivedLimits.newPerDay) {
        setNewLimitInput((current) =>
          current === prev.newPerDay ? derivedLimits.newPerDay : current,
        );
      }
      if (prev.reviewsPerDay !== derivedLimits.reviewsPerDay) {
        setReviewsLimitInput((current) =>
          current === prev.reviewsPerDay ? derivedLimits.reviewsPerDay : current,
        );
      }
    }
    prevLimitsSyncRef.current = {
      deckId: deck.id,
      studyDay: currentStudyDay,
      newPerDay: derivedLimits.newPerDay,
      reviewsPerDay: derivedLimits.reviewsPerDay,
    };
  }, [deck.id, currentStudyDay, derivedLimits.newPerDay, derivedLimits.reviewsPerDay]);

  const totalDue = deck.counts.newCount + deck.counts.learnCount + deck.counts.dueCount;
  const isCaughtUp = totalDue === 0;
  const isBusy = busy || savingLimits || unburying;
  const deadlineStatus = deck.examDeadlineStatus;

  const permanentLimitActive =
    Boolean(deck.overrides.dailyLimits) &&
    (deck.overrides.dailyLimits?.studyDay === null ||
      deck.overrides.dailyLimits?.studyDay === undefined) &&
    (deck.overrides.dailyLimits?.newPerDay != null ||
      deck.overrides.dailyLimits?.reviewsPerDay != null);

  async function handleSubmitTodayLimits(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!onSaveTodayLimits) {
      return;
    }
    setLimitsError(null);

    const hasNew = newLimitInput.trim().length > 0;
    const hasReviews = reviewsLimitInput.trim().length > 0;
    if (!hasNew && !hasReviews) {
      setLimitsError("Enter at least one today-only daily limit, or reset to defaults.");
      return;
    }

    const parsedNew = hasNew ? Number(newLimitInput.trim()) : null;
    const parsedReviews = hasReviews ? Number(reviewsLimitInput.trim()) : null;
    if (parsedNew !== null && (!Number.isInteger(parsedNew) || parsedNew < 0)) {
      setLimitsError("Today's new cards limit must be a non-negative integer.");
      return;
    }
    if (parsedReviews !== null && (!Number.isInteger(parsedReviews) || parsedReviews < 0)) {
      setLimitsError("Today's reviews limit must be a non-negative integer.");
      return;
    }

    setSavingLimits(true);
    try {
      await onSaveTodayLimits({
        newPerDay: parsedNew,
        reviewsPerDay: parsedReviews,
      });
    } catch (error) {
      setLimitsError(error instanceof Error ? error.message : "Could not save today's limits.");
    } finally {
      setSavingLimits(false);
    }
  }

  async function handleClearLimits() {
    if (!onClearTodayLimits) {
      return;
    }
    setLimitsError(null);
    setSavingLimits(true);
    try {
      await onClearTodayLimits();
      setNewLimitInput("");
      setReviewsLimitInput("");
    } catch (error) {
      setLimitsError(error instanceof Error ? error.message : "Could not reset today's limits.");
    } finally {
      setSavingLimits(false);
    }
  }

  async function handleUnbury() {
    if (!onUnburySubtree) {
      return;
    }
    setUnburying(true);
    try {
      await onUnburySubtree();
    } finally {
      setUnburying(false);
    }
  }

  return (
    <section
      aria-labelledby="deck-overview-heading"
      data-testid="deck-overview-screen"
      className="mx-auto max-w-3xl space-y-5"
    >
      {statusMessage ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="deck-overview-status"
          className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 text-sm text-card-foreground"
        >
          <span>{statusMessage}</span>
          {onDismissStatus ? (
            <button
              type="button"
              onClick={onDismissStatus}
              className="rounded-md px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Dismiss
            </button>
          ) : null}
        </div>
      ) : null}

      {errorMessage ? (
        <div
          role="alert"
          data-testid="deck-overview-error"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive-text"
        >
          {errorMessage}
        </div>
      ) : null}

      {/* Hero / Congratulations Card */}
      <div className="rounded-2xl border border-border bg-card p-6 text-card-foreground shadow-xs sm:p-7">
        <div className="flex items-start gap-3.5">
          {isCaughtUp ? (
            <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
              <CheckCircleIcon className="h-6 w-6" />
            </span>
          ) : null}
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {isCaughtUp ? "All caught up" : "Deck Overview"}
            </p>
            <h1
              id="deck-overview-heading"
              className="mt-0.5 truncate text-2xl font-semibold tracking-tight"
            >
              {deck.path}
            </h1>
            <p className="mt-1.5 text-sm text-muted-foreground">
              {isCaughtUp
                ? deck.counts.totalCards > 0
                  ? `Congratulations! You have finished all due Cards in this Deck for ${currentStudyDay} (${deck.counts.totalCards} total ${deck.counts.totalCards === 1 ? "Card" : "Cards"}).`
                  : "This Deck has no Cards yet. Add a Note to begin studying."
                : `${totalDue} ${totalDue === 1 ? "Card" : "Cards"} ready to study today (${deck.counts.totalCards} total ${deck.counts.totalCards === 1 ? "Card" : "Cards"} in subtree).`}
            </p>
          </div>
        </div>

        {/* Today's Queue Breakdown */}
        <div className="mt-5 grid grid-cols-3 gap-3">
          <div className="rounded-xl border border-border bg-background/60 p-3.5 text-center">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">New</p>
            <p
              data-testid="deck-overview-count-new"
              className={cn(
                "mt-1 font-mono text-2xl font-semibold tabular-nums",
                deck.counts.newCount > 0 ? "text-primary" : "text-muted-foreground/60",
              )}
            >
              {deck.counts.newCount}
            </p>
          </div>
          <div className="rounded-xl border border-border bg-background/60 p-3.5 text-center">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Learn
            </p>
            <p
              data-testid="deck-overview-count-learn"
              className={cn(
                "mt-1 font-mono text-2xl font-semibold tabular-nums",
                deck.counts.learnCount > 0 ? "text-destructive-text" : "text-muted-foreground/60",
              )}
            >
              {deck.counts.learnCount}
            </p>
          </div>
          <div className="rounded-xl border border-border bg-background/60 p-3.5 text-center">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Due</p>
            <p
              data-testid="deck-overview-count-due"
              className={cn(
                "mt-1 font-mono text-2xl font-semibold tabular-nums",
                deck.counts.dueCount > 0
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-muted-foreground/60",
              )}
            >
              {deck.counts.dueCount}
            </p>
          </div>
        </div>

        {/* Primary CTA Row */}
        <div className="mt-6 flex flex-wrap items-center gap-3">
          {totalDue > 0 ? (
            <Button
              type="button"
              disabled={isBusy}
              data-testid="deck-overview-study-now"
              onClick={onStudyNow}
              className="min-h-11 px-5"
            >
              Study Now
            </Button>
          ) : null}

          {customStudySlot}

          {onAddNote ? (
            <Button
              type="button"
              variant={totalDue > 0 ? "outline" : "default"}
              disabled={isBusy}
              onClick={onAddNote}
              className="min-h-11"
            >
              <PlusIcon className="h-4 w-4" />
              <span>Add Note</span>
            </Button>
          ) : null}

          {topUndoLabel && onUndo ? (
            <Button
              type="button"
              variant="ghost"
              disabled={isBusy}
              title={topUndoLabel}
              aria-label={topUndoLabel}
              onClick={() => void onUndo()}
              className="min-h-11"
            >
              <UndoIcon className="h-4 w-4" />
              <span>Undo</span>
            </Button>
          ) : null}

          <Button type="button" variant="outline" onClick={onBackToDecks} className="min-h-11">
            <ArrowLeftIcon className="h-4 w-4" />
            <span>Back to Decks</span>
          </Button>
        </div>
      </div>

      {/* Buried Cards & Subtree Unbury */}
      <div
        data-testid="deck-overview-buried-section"
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xs"
      >
        <div className="space-y-1">
          <h2 className="text-sm font-semibold">Buried Cards</h2>
          <p className="text-xs text-muted-foreground">
            <span
              data-testid="deck-overview-buried-count"
              className="font-semibold text-foreground"
            >
              {deck.buriedCount}
            </span>{" "}
            {deck.buriedCount === 1 ? "Card is" : "Cards are"} currently buried (manual or sibling)
            in this Deck subtree. Buried Cards return automatically on the next Study Day.
          </p>
        </div>
        {deck.buriedCount > 0 && onUnburySubtree ? (
          <Button
            type="button"
            variant="outline"
            disabled={isBusy}
            data-testid="deck-overview-unbury-button"
            onClick={() => void handleUnbury()}
            className="min-h-11"
          >
            {unburying
              ? "Unburying..."
              : `Unbury ${deck.buriedCount} ${deck.buriedCount === 1 ? "Card" : "Cards"}`}
          </Button>
        ) : null}
      </div>

      {/* Exam Deadline Status & Pace */}
      <div
        data-testid="deck-overview-exam-deadline"
        className="rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xs"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <CalendarIcon className="h-4 w-4 text-primary" />
              <h2 className="text-sm font-semibold">Exam Deadline</h2>
              {deadlineStatus ? (
                <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-secondary-foreground">
                  {deadlineStatus.isInherited
                    ? `Inherited from ${deadlineStatus.sourceDeckPath}`
                    : deck.inheritedExamDeadline
                      ? "Overrides ancestor"
                      : "Set on this Deck"}
                </span>
              ) : null}
            </div>

            {deadlineStatus ? (
              <div className="space-y-1.5 pt-1 text-xs text-muted-foreground">
                <p>
                  Target{" "}
                  <span className="font-mono font-semibold text-foreground">
                    {deadlineStatus.examDeadline.targetDate}
                  </span>{" "}
                  ({formatCountdownLabel(deadlineStatus.daysUntilTarget)}) · lead-time margin{" "}
                  <span className="font-mono">{deadlineStatus.examDeadline.leadTimeDays}d</span> (
                  {deadlineStatus.marginDate})
                </p>
                {deadlineStatus.isActiveFuture ? (
                  <p>
                    Remaining backlog:{" "}
                    <span className="font-semibold text-foreground">
                      {deadlineStatus.backlogCount}
                    </span>{" "}
                    ({deadlineStatus.remainingDueCount} due · {deadlineStatus.remainingNewCount}{" "}
                    new) · Pace needed:{" "}
                    <span className="font-semibold text-foreground">
                      {deadlineStatus.requiredDailyPace}/day
                    </span>
                  </p>
                ) : (
                  <p>
                    This Exam Deadline has passed and is silently inactive without modifying FSRS
                    memory parameters.
                  </p>
                )}
                {deadlineStatus.lowNewPerDayWarning ? (
                  <div
                    role="status"
                    data-testid="deck-overview-low-new-warning"
                    className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 font-medium text-amber-700 dark:text-amber-300"
                  >
                    <AlertTriangleIcon className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      Low new/day limit ({deadlineStatus.effectiveNewPerDay}/day &lt;{" "}
                      {deadlineStatus.requiredNewPerDay}/day needed before{" "}
                      {deadlineStatus.marginDate})
                    </span>
                  </div>
                ) : null}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                No Exam Deadline set. Attach a target exam date to cap review intervals ahead of
                exam day.
              </p>
            )}
          </div>

          {onSaveExamDeadline ? (
            <Button
              type="button"
              variant="outline"
              disabled={isBusy}
              data-testid="deck-overview-manage-exam-deadline"
              onClick={() => setExamDialogOpen(true)}
              className="min-h-11"
            >
              {deadlineStatus ? "Manage Exam Deadline" : "Set Exam Deadline"}
            </Button>
          ) : null}
        </div>
      </div>

      {/* Today-only Daily Limit Overrides */}
      {onSaveTodayLimits ? (
        <form
          onSubmit={handleSubmitTodayLimits}
          data-testid="deck-overview-today-limits"
          className="space-y-4 rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xs"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold">Today-only Daily Limits</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Override limits for <span className="font-mono">{currentStudyDay}</span> only.
                {preset
                  ? ` Preset "${preset.name}" defaults: ${preset.config.newPerDay} new/day · ${preset.config.reviewsPerDay} reviews/day.`
                  : ""}
                {permanentLimitActive
                  ? " Today-only values take precedence for the limits you set. Permanent limits are kept."
                  : ""}
              </p>
            </div>
            {derivedLimits.hasTodayOverride && onClearTodayLimits ? (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleClearLimits()}
                className="min-h-9 rounded-md px-2 text-xs font-medium text-primary hover:underline"
              >
                Reset today&apos;s limits
              </button>
            ) : null}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label
                htmlFor="deck-overview-today-new"
                className="block text-xs font-medium text-foreground"
              >
                New cards today
              </label>
              <input
                id="deck-overview-today-new"
                type="number"
                min={0}
                step={1}
                disabled={isBusy}
                placeholder={String(preset?.config.newPerDay ?? 20)}
                value={newLimitInput}
                onChange={(event) => setNewLimitInput(event.target.value)}
                className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="deck-overview-today-reviews"
                className="block text-xs font-medium text-foreground"
              >
                Reviews today
              </label>
              <input
                id="deck-overview-today-reviews"
                type="number"
                min={0}
                step={1}
                disabled={isBusy}
                placeholder={String(preset?.config.reviewsPerDay ?? 200)}
                value={reviewsLimitInput}
                onChange={(event) => setReviewsLimitInput(event.target.value)}
                className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </div>
          </div>

          {limitsError ? (
            <div
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive-text"
            >
              {limitsError}
            </div>
          ) : null}

          <div className="flex justify-end">
            <Button type="submit" variant="outline" disabled={isBusy} className="min-h-11">
              {savingLimits ? "Saving..." : "Save today's limits"}
            </Button>
          </div>
        </form>
      ) : null}

      {onSaveExamDeadline ? (
        <ExamDeadlineDialog
          open={examDialogOpen}
          deck={{
            id: deck.id,
            name: deck.name,
            path: deck.path,
            ownExamDeadline: deck.overrides.examDeadline ?? null,
            inheritedExamDeadline: deck.inheritedExamDeadline,
          }}
          currentStudyDay={currentStudyDay}
          onClose={() => setExamDialogOpen(false)}
          onSave={async ({ examDeadline }) => {
            await onSaveExamDeadline(examDeadline);
          }}
        />
      ) : null}
    </section>
  );
}
