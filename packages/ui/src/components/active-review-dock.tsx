import type { AudioCue } from "@openstudy/card-runtime";
import type { ReviewRating } from "@openstudy/domain";
import type { ReactNode, RefObject } from "react";
import type { ReviewSwipeState } from "../lib/review-swipe";
import { cn } from "../lib/utils";
import {
  type ActiveReviewCardFront,
  type ActiveReviewRevealState,
  type ActiveReviewToast,
  type ActiveReviewUndoSummary,
  formatTimerClock,
} from "./active-review-types";
import { AudioPlayerDock, type AudioPlayerDockHandle } from "./audio-player-dock";
import { Button } from "./button";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CheckCircleIcon,
  ClockIcon,
  PlusIcon,
  UndoIcon,
} from "./icons";

interface RatingButtonConfig {
  readonly rating: ReviewRating;
  readonly label: string;
  readonly keyHint: string;
  readonly toneClass: string;
}

const RATING_BUTTONS: readonly RatingButtonConfig[] = [
  {
    rating: 1,
    label: "Again",
    keyHint: "1",
    toneClass: "border-destructive/40 bg-destructive/10 text-destructive hover:bg-destructive/20",
  },
  {
    rating: 2,
    label: "Hard",
    keyHint: "2",
    toneClass:
      "border-amber-500/40 bg-amber-500/10 text-amber-700 hover:bg-amber-500/20 dark:text-amber-300",
  },
  {
    rating: 3,
    label: "Good",
    keyHint: "3",
    toneClass:
      "border-emerald-600/40 bg-emerald-600/10 text-emerald-700 hover:bg-emerald-600/20 dark:text-emerald-300",
  },
  {
    rating: 4,
    label: "Easy",
    keyHint: "4",
    toneClass: "border-primary/40 bg-primary/10 text-primary hover:bg-primary/20",
  },
];

export interface ActiveReviewToastBannerProps {
  readonly toast: ActiveReviewToast | null;
  readonly canUndo: boolean;
  readonly busy: boolean;
  readonly onUndo: () => void;
  readonly onDismiss?: () => void;
}

export function ActiveReviewToastBanner({
  toast,
  canUndo,
  busy,
  onUndo,
  onDismiss,
}: ActiveReviewToastBannerProps) {
  if (!toast) {
    return null;
  }

  return (
    <div
      role={toast.tone === "info" ? "status" : "alert"}
      aria-live={toast.tone === "info" ? "polite" : "assertive"}
      data-testid="study-toast"
      data-toast-tone={toast.tone}
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm shadow-xs",
        toast.tone === "error" && "border-destructive/40 bg-destructive/10 text-destructive",
        toast.tone === "warning" &&
          "border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200",
        toast.tone === "info" && "border-border bg-card text-card-foreground",
      )}
    >
      <div className="flex items-center gap-2">
        {toast.tone !== "info" ? <AlertTriangleIcon className="h-4 w-4 shrink-0" /> : null}
        <span>{toast.message}</span>
      </div>
      <div className="flex items-center gap-2">
        {toast.canUndo && canUndo ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={onUndo}
            className="min-h-11 min-w-11"
          >
            Undo
          </Button>
        ) : null}
        {onDismiss ? (
          <button
            type="button"
            onClick={onDismiss}
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md px-3 py-1 text-xs font-medium opacity-80 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Dismiss
          </button>
        ) : null}
      </div>
    </div>
  );
}

export interface ActiveReviewCaughtUpProps {
  readonly deckName: string;
  readonly deckPath: string;
  readonly totalCardsInDeck: number;
  readonly busy: boolean;
  readonly topUndo: ActiveReviewUndoSummary | null;
  readonly liveAnnouncement: string | null;
  readonly toastBanner: ReactNode;
  readonly caughtUpContent?: ReactNode;
  readonly onExit: () => void;
  readonly onAddNote?: () => void;
  readonly onUndo: () => void;
}

export function ActiveReviewCaughtUp({
  deckName,
  deckPath,
  totalCardsInDeck,
  busy,
  topUndo,
  liveAnnouncement,
  toastBanner,
  caughtUpContent,
  onExit,
  onAddNote,
  onUndo,
}: ActiveReviewCaughtUpProps) {
  if (caughtUpContent) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <div className="sr-only" role="status" aria-live="polite">
          {liveAnnouncement ?? ""}
        </div>
        {toastBanner}
        {caughtUpContent}
      </div>
    );
  }

  return (
    <section aria-labelledby="study-caught-up-heading" className="mx-auto max-w-2xl space-y-5">
      <div className="sr-only" role="status" aria-live="polite">
        {liveAnnouncement ?? ""}
      </div>

      {toastBanner}

      <div className="rounded-2xl border border-border bg-card p-6 text-card-foreground shadow-xs sm:p-8">
        <div className="flex items-start gap-3">
          <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
            <CheckCircleIcon className="h-6 w-6" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              All caught up
            </p>
            <h1
              id="study-caught-up-heading"
              className="mt-0.5 truncate text-2xl font-semibold tracking-tight"
            >
              {deckPath || deckName || "All caught up"}
            </h1>
            <p className="mt-2 text-sm text-muted-foreground">
              {totalCardsInDeck > 0
                ? `No due Cards remaining in this Deck right now (${totalCardsInDeck} total ${totalCardsInDeck === 1 ? "Card" : "Cards"}).`
                : "This Deck has no Cards yet. Add a Note to begin studying."}
            </p>
          </div>
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <Button type="button" variant="outline" className="min-h-11" onClick={onExit}>
            <ArrowLeftIcon className="h-4 w-4" />
            <span>Back to Decks</span>
          </Button>

          {onAddNote ? (
            <Button type="button" className="min-h-11" onClick={onAddNote}>
              <PlusIcon className="h-4 w-4" />
              <span>Add Note</span>
            </Button>
          ) : null}

          {topUndo ? (
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              title={topUndo.label}
              aria-label={topUndo.label}
              onClick={onUndo}
              className="min-h-11"
            >
              <UndoIcon className="h-4 w-4" />
              <span>Undo</span>
            </Button>
          ) : null}
        </div>
      </div>
    </section>
  );
}

export interface ActiveReviewWaitingLearningProps {
  readonly waitingLearningCount: number;
  readonly waitingRemainingSeconds: number;
  readonly busy: boolean;
  readonly onStudyEarly: () => void;
  readonly onExit: () => void;
}

export function ActiveReviewWaitingLearning({
  waitingLearningCount,
  waitingRemainingSeconds,
  busy,
  onStudyEarly,
  onExit,
}: ActiveReviewWaitingLearningProps) {
  return (
    <section
      aria-labelledby="waiting-learning-heading"
      data-testid="study-waiting-learning"
      className="my-auto rounded-2xl border border-border bg-card p-6 text-center text-card-foreground shadow-xs sm:p-8"
    >
      <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
        <ClockIcon className="h-6 w-6" />
      </div>
      <h2 id="waiting-learning-heading" className="mt-4 text-xl font-semibold tracking-tight">
        Learning {waitingLearningCount === 1 ? "Card" : "Cards"} Coming Up
      </h2>
      <p className="mt-2 text-sm text-muted-foreground">
        {waitingLearningCount}{" "}
        {waitingLearningCount === 1 ? "intraday learning Card is" : "intraday learning Cards are"}{" "}
        scheduled outside your learn-ahead window.
      </p>
      <p
        data-testid="waiting-countdown"
        className="mt-4 font-mono text-3xl font-semibold tabular-nums"
      >
        {formatTimerClock(waitingRemainingSeconds)}
      </p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
        <Button type="button" disabled={busy} onClick={onStudyEarly} className="min-h-12 px-5">
          Study learning cards early
        </Button>
        <Button type="button" variant="outline" onClick={onExit} className="min-h-12">
          Back to Decks
        </Button>
      </div>
    </section>
  );
}

export function ActiveReviewSwipeOverlay({
  swipeState,
}: {
  readonly swipeState: ReviewSwipeState;
}) {
  if (swipeState.phase !== "dragging") {
    return null;
  }

  return (
    <div
      data-testid="study-swipe-preview"
      data-swipe-direction={swipeState.direction}
      data-swipe-will-commit={swipeState.willCommit ? "true" : "false"}
      className={cn(
        "pointer-events-none absolute inset-x-0 top-2 z-20 flex items-center justify-between rounded-xl border px-4 py-2.5 text-sm font-semibold shadow-md backdrop-blur-xs transition-colors",
        swipeState.direction === "left"
          ? swipeState.willCommit
            ? "border-destructive bg-destructive/95 text-destructive-foreground"
            : "border-destructive/50 bg-card/95 text-destructive"
          : swipeState.willCommit
            ? "border-emerald-600 bg-emerald-600 text-white"
            : "border-emerald-600/50 bg-card/95 text-emerald-700 dark:text-emerald-300",
      )}
    >
      <span>
        {swipeState.direction === "left"
          ? swipeState.willCommit
            ? "← Release to rate Again"
            : "← Swipe further for Again (drag back to cancel)"
          : swipeState.willCommit
            ? "Release to rate Good →"
            : "Swipe further for Good → (drag back to cancel)"}
      </span>
      <span className="font-mono text-xs tabular-nums">
        {Math.round(swipeState.progress * 100)}%
      </span>
    </div>
  );
}

export interface ActiveReviewDockProps {
  readonly card: ActiveReviewCardFront;
  readonly isRevealed: boolean;
  readonly reveal: ActiveReviewRevealState | null;
  readonly busy: boolean;
  readonly typedAnswer: string;
  readonly showNextIntervals: boolean;
  readonly activeAudioCues: readonly AudioCue[];
  readonly activeAudioFaceKey: string;
  readonly mediaUrls?: Readonly<Record<string, string>>;
  readonly autoplayMuted: boolean;
  readonly onAutoplayMutedChange: (muted: boolean) => void;
  readonly audioDockRef: RefObject<AudioPlayerDockHandle | null>;
  readonly revealedFocusRef: RefObject<HTMLDivElement | null>;
  readonly onTriggerReveal: (explicitSubmission?: string) => void;
  readonly onTriggerRate: (rating: ReviewRating) => void;
}

export function ActiveReviewDock({
  card,
  isRevealed,
  reveal,
  busy,
  typedAnswer,
  showNextIntervals,
  activeAudioCues,
  activeAudioFaceKey,
  mediaUrls,
  autoplayMuted,
  onAutoplayMutedChange,
  audioDockRef,
  revealedFocusRef,
  onTriggerReveal,
  onTriggerRate,
}: ActiveReviewDockProps) {
  return (
    <footer
      data-testid="study-action-dock"
      className="sticky bottom-0 z-20 shrink-0 border-t border-border bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-xs"
    >
      <div className="mx-auto max-w-[720px] space-y-2.5 px-4 py-3 sm:px-6 sm:py-4">
        {activeAudioCues.length > 0 ? (
          <AudioPlayerDock
            ref={audioDockRef}
            cues={activeAudioCues}
            faceKey={activeAudioFaceKey}
            mediaUrls={mediaUrls}
            autoplay
            autoplayMuted={autoplayMuted}
            onAutoplayMutedChange={onAutoplayMutedChange}
          />
        ) : null}
        {!isRevealed ? (
          <div className="flex justify-center">
            <Button
              type="button"
              disabled={busy}
              data-testid="study-reveal-button"
              onClick={() => onTriggerReveal(card.hasTypeIn ? typedAnswer : undefined)}
              className="min-h-12 w-full text-base sm:max-w-sm"
            >
              {card.hasTypeIn ? "Submit Answer" : "Show Answer"}
            </Button>
          </div>
        ) : reveal ? (
          <div>
            <div
              ref={revealedFocusRef}
              tabIndex={-1}
              data-testid="study-revealed-focus-anchor"
              className="sr-only outline-none"
            />
            <fieldset className="grid grid-cols-2 gap-2 border-0 p-0 sm:grid-cols-4 sm:gap-3">
              <legend className="sr-only">Rate your recall</legend>
              {RATING_BUTTONS.map((btn) => {
                const preview = reveal.ratingPreviews[btn.rating];
                return (
                  <button
                    key={btn.rating}
                    type="button"
                    disabled={busy}
                    data-testid={`rate-button-${btn.rating}`}
                    onClick={() => onTriggerRate(btn.rating)}
                    className={cn(
                      "flex min-h-12 flex-col items-center justify-center rounded-xl border px-3 py-2 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
                      btn.toneClass,
                    )}
                  >
                    <span className="flex items-center gap-1.5 text-sm font-semibold">
                      <span>{btn.label}</span>
                      <kbd className="hidden rounded border border-current/25 px-1 font-mono text-[10px] opacity-75 sm:inline">
                        {btn.keyHint}
                      </kbd>
                    </span>
                    {showNextIntervals ? (
                      <span
                        data-testid={`rate-interval-${btn.rating}`}
                        className="mt-0.5 font-mono text-xs opacity-85"
                      >
                        {preview.label}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </fieldset>
          </div>
        ) : null}
      </div>
    </footer>
  );
}
