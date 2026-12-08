import type { RefObject } from "react";
import { formatPrimaryShortcutLabel } from "../lib/shortcuts";
import { cn } from "../lib/utils";
import {
  type ActiveReviewCardAction,
  type ActiveReviewCardFront,
  type ActiveReviewCounts,
  type ActiveReviewStatus,
  type ActiveReviewUndoSummary,
  formatTimerClock,
} from "./active-review-types";
import {
  ArrowLeftIcon,
  ClockIcon,
  EditIcon,
  MoreHorizontalIcon,
  TrashIcon,
  UndoIcon,
} from "./icons";

export interface ActiveReviewHeaderProps {
  readonly headerRef: RefObject<HTMLElement | null>;
  readonly menuContainerRef: RefObject<HTMLDivElement | null>;
  readonly deckPath: string;
  readonly filteredDeckMode: "reschedule" | "cram" | null;
  readonly status: ActiveReviewStatus;
  readonly card: ActiveReviewCardFront | null;
  readonly counts: ActiveReviewCounts;
  readonly showRemainingCounts: boolean;
  readonly showReviewTimer: boolean;
  readonly elapsedSeconds: number;
  readonly busy: boolean;
  readonly topUndo: ActiveReviewUndoSummary | null;
  readonly menuOpen: boolean;
  readonly isMac: boolean;
  readonly hasSetDueDate: boolean;
  readonly hasResetCard: boolean;
  readonly onExit: () => void;
  readonly onEditNote?: () => void;
  readonly onUndo: () => void;
  readonly onToggleMenu: () => void;
  readonly onCloseMenu: () => void;
  readonly onCardAction: (action: ActiveReviewCardAction) => void;
  readonly onOpenSetDueDate: () => void;
  readonly onOpenResetCard: () => void;
  readonly onOpenCardInfo: () => void;
  readonly onToggleReviewTimer: () => void;
}

export function ActiveReviewHeader({
  headerRef,
  menuContainerRef,
  deckPath,
  filteredDeckMode,
  status,
  card,
  counts,
  showRemainingCounts,
  showReviewTimer,
  elapsedSeconds,
  busy,
  topUndo,
  menuOpen,
  isMac,
  hasSetDueDate,
  hasResetCard,
  onExit,
  onEditNote,
  onUndo,
  onToggleMenu,
  onCloseMenu,
  onCardAction,
  onOpenSetDueDate,
  onOpenResetCard,
  onOpenCardInfo,
  onToggleReviewTimer,
}: ActiveReviewHeaderProps) {
  const setDueDateHint = formatPrimaryShortcutLabel("review.set_due_date", isMac);
  const resetCardHint = formatPrimaryShortcutLabel("review.reset_card", isMac);
  const trashNoteHint = formatPrimaryShortcutLabel("review.trash_note", isMac);

  return (
    <header
      ref={headerRef}
      className="sticky top-0 z-30 shrink-0 border-b border-border bg-background/95 backdrop-blur-xs"
    >
      <div className="mx-auto flex h-14 max-w-4xl items-center justify-between gap-2 px-3 sm:px-5">
        {/* Left: Exit + Deck path */}
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            aria-label="Exit study to Decks"
            onClick={onExit}
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-md px-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ArrowLeftIcon className="h-4 w-4" />
            <span className="hidden sm:inline">Decks</span>
          </button>
          <h1
            className="min-w-0 truncate text-sm font-semibold tracking-tight sm:text-base"
            title={deckPath}
          >
            {deckPath}
          </h1>
          {filteredDeckMode ? (
            <span
              data-testid="study-filtered-mode-pill"
              className={cn(
                "inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold",
                filteredDeckMode === "reschedule"
                  ? "bg-primary/15 text-primary"
                  : "bg-amber-500/15 text-amber-700 dark:text-amber-300",
              )}
            >
              {filteredDeckMode === "reschedule" ? "Filtered · Reschedule" : "Filtered · Cram"}
            </span>
          ) : null}
        </div>

        {/* Right: Remaining counts, opt-in timer, Undo, and overflow menu */}
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
          {showRemainingCounts ? (
            <div className="flex items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1 font-mono text-xs tabular-nums sm:text-sm">
              <span className="sr-only">
                Remaining card counts: {counts.newCount} new, {counts.learnCount} learn,{" "}
                {counts.dueCount} due
              </span>
              <span
                data-testid="study-count-new"
                title="New cards remaining"
                className={cn(
                  "font-semibold",
                  counts.newCount > 0 ? "text-primary" : "text-muted-foreground/60",
                )}
              >
                {counts.newCount}
              </span>
              <span className="text-border" aria-hidden="true">
                /
              </span>
              <span
                data-testid="study-count-learn"
                title="Learning cards remaining"
                className={cn(
                  "font-semibold",
                  counts.learnCount > 0 ? "text-destructive-text" : "text-muted-foreground/60",
                )}
              >
                {counts.learnCount}
              </span>
              <span className="text-border" aria-hidden="true">
                /
              </span>
              <span
                data-testid="study-count-due"
                title="Due review cards remaining"
                className={cn(
                  "font-semibold",
                  counts.dueCount > 0
                    ? "text-emerald-600 dark:text-emerald-400"
                    : "text-muted-foreground/60",
                )}
              >
                {counts.dueCount}
              </span>
            </div>
          ) : null}

          {status === "active" && showReviewTimer ? (
            <span
              data-testid="study-elapsed-timer"
              title={`Elapsed time (capped at ${card?.maxAnswerSeconds ?? 60}s)`}
              className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 font-mono text-xs tabular-nums text-muted-foreground"
            >
              <ClockIcon className="h-3.5 w-3.5" />
              <span>{formatTimerClock(elapsedSeconds)}</span>
            </span>
          ) : null}

          {status === "active" && card && onEditNote ? (
            <button
              type="button"
              disabled={busy}
              title="Edit Note (E)"
              aria-label="Edit Note"
              data-testid="study-edit-note-button"
              onClick={() => {
                onCloseMenu();
                onEditNote();
              }}
              className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-md px-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
            >
              <EditIcon className="h-4 w-4" />
              <span className="hidden sm:inline">Edit</span>
            </button>
          ) : null}

          <button
            type="button"
            disabled={busy || !topUndo}
            title={topUndo ? topUndo.label : "Nothing to undo"}
            aria-label={topUndo ? topUndo.label : "Undo"}
            data-testid="study-undo-button"
            onClick={onUndo}
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
          >
            <UndoIcon className="h-4 w-4" />
          </button>

          {status === "active" && card ? (
            <div className="relative" ref={menuContainerRef}>
              <button
                type="button"
                aria-label="Card actions"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                disabled={busy}
                onClick={onToggleMenu}
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <MoreHorizontalIcon className="h-4 w-4" />
              </button>

              {menuOpen ? (
                <div
                  role="menu"
                  aria-label="Card study actions"
                  className="absolute right-0 top-12 z-40 w-52 rounded-xl border border-border bg-card p-1 text-card-foreground shadow-lg"
                >
                  {onEditNote ? (
                    <>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          onCloseMenu();
                          onEditNote();
                        }}
                        className="flex min-h-11 w-full items-center justify-between rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <span className="inline-flex items-center gap-2">
                          <EditIcon className="h-3.5 w-3.5" />
                          <span>Edit Note</span>
                        </span>
                        <kbd className="font-mono text-xs text-muted-foreground">E</kbd>
                      </button>
                      <div className="my-1 border-t border-border" />
                    </>
                  ) : null}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onCloseMenu();
                      onCardAction("bury_card");
                    }}
                    className="flex min-h-11 w-full items-center justify-between rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span>Bury Card</span>
                    <kbd className="font-mono text-xs text-muted-foreground">-</kbd>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onCloseMenu();
                      onCardAction("bury_note");
                    }}
                    className="flex min-h-11 w-full items-center justify-between rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span>Bury Note</span>
                    <kbd className="font-mono text-xs text-muted-foreground">=</kbd>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onCloseMenu();
                      onCardAction("suspend_card");
                    }}
                    className="flex min-h-11 w-full items-center justify-between rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span>Suspend Card</span>
                    <kbd className="font-mono text-xs text-muted-foreground">@</kbd>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onCloseMenu();
                      onCardAction("suspend_note");
                    }}
                    className="flex min-h-11 w-full items-center justify-between rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span>Suspend Note</span>
                    <kbd className="font-mono text-xs text-muted-foreground">!</kbd>
                  </button>
                  {hasSetDueDate || hasResetCard ? (
                    <>
                      <div className="my-1 border-t border-border" />
                      {hasSetDueDate ? (
                        <button
                          type="button"
                          role="menuitem"
                          data-testid="study-menu-set-due-date"
                          onClick={() => {
                            onCloseMenu();
                            onOpenSetDueDate();
                          }}
                          className="flex min-h-11 w-full items-center justify-between rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <span>Set Due Date…</span>
                          <kbd className="font-mono text-xs text-muted-foreground">
                            {setDueDateHint}
                          </kbd>
                        </button>
                      ) : null}
                      {hasResetCard ? (
                        <button
                          type="button"
                          role="menuitem"
                          data-testid="study-menu-reset-card"
                          onClick={() => {
                            onCloseMenu();
                            onOpenResetCard();
                          }}
                          className="flex min-h-11 w-full items-center justify-between rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <span>Reset Card…</span>
                          <kbd className="font-mono text-xs text-muted-foreground">
                            {resetCardHint}
                          </kbd>
                        </button>
                      ) : null}
                    </>
                  ) : null}
                  <div className="my-1 border-t border-border" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onCloseMenu();
                      onOpenCardInfo();
                    }}
                    className="flex min-h-11 w-full items-center justify-between rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span>Card Info</span>
                    <kbd className="font-mono text-xs text-muted-foreground">I</kbd>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onCloseMenu();
                      onToggleReviewTimer();
                    }}
                    className="flex min-h-11 w-full items-center justify-between rounded-md px-3 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span>{showReviewTimer ? "Hide timer" : "Show timer"}</span>
                  </button>
                  <div className="my-1 border-t border-border" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onCloseMenu();
                      onCardAction("trash_note");
                    }}
                    className="flex min-h-11 w-full items-center justify-between rounded-md px-3 py-1.5 text-left text-sm text-destructive-text hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="inline-flex items-center gap-2">
                      <TrashIcon className="h-3.5 w-3.5" />
                      <span>Delete to Trash</span>
                    </span>
                    <kbd className="font-mono text-xs opacity-75">{trashNoteHint}</kbd>
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
}
