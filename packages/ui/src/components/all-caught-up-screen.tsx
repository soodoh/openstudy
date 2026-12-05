import type { ReactNode } from "react";
import { Button } from "./button";
import { ArrowLeftIcon, CheckCircleIcon, PlusIcon } from "./icons";

export interface AllCaughtUpScreenProps {
  readonly totalCardsInCollection: number;
  readonly totalBuriedCount?: number;
  readonly studyDay?: string;
  /** Extension seam for ticket #56 Custom Study dialog trigger. */
  readonly customStudySlot?: ReactNode;
  readonly onBackToDecks: () => void;
  readonly onAddNote?: () => void;
}

export function AllCaughtUpScreen({
  totalCardsInCollection,
  totalBuriedCount = 0,
  studyDay,
  customStudySlot,
  onBackToDecks,
  onAddNote,
}: AllCaughtUpScreenProps) {
  return (
    <section
      aria-labelledby="all-caught-up-heading"
      data-testid="all-caught-up-screen"
      className="mx-auto max-w-2xl space-y-5"
    >
      <div className="rounded-2xl border border-border bg-card p-6 text-card-foreground shadow-xs sm:p-8">
        <div className="flex items-start gap-3.5">
          <span className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
            <CheckCircleIcon className="h-6 w-6" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Study
            </p>
            <h1 id="all-caught-up-heading" className="mt-0.5 text-2xl font-semibold tracking-tight">
              All caught up
            </h1>
            <p className="mt-2 text-sm text-muted-foreground">
              {totalCardsInCollection > 0
                ? `No Cards are due across any of your Decks right now${studyDay ? ` for ${studyDay}` : ""} (${totalCardsInCollection} total ${totalCardsInCollection === 1 ? "Card" : "Cards"}).`
                : "Your Collection has no Cards yet. Add a Note to start studying."}
            </p>
            {totalBuriedCount > 0 ? (
              <p className="mt-2 text-xs text-muted-foreground">
                {totalBuriedCount} {totalBuriedCount === 1 ? "Card is" : "Cards are"} buried until
                tomorrow. Open a Deck Overview from Decks to unbury early.
              </p>
            ) : null}
          </div>
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <Button type="button" onClick={onBackToDecks} className="min-h-11">
            <ArrowLeftIcon className="h-4 w-4" />
            <span>Back to Decks</span>
          </Button>

          {customStudySlot}

          {onAddNote ? (
            <Button type="button" variant="outline" onClick={onAddNote} className="min-h-11">
              <PlusIcon className="h-4 w-4" />
              <span>Add Note</span>
            </Button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
