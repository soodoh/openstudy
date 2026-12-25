import type { FilteredDeck } from "@openstudy/domain";
import { useRef, useState } from "react";
import { useModalFocusTrap } from "../lib/focus-trap";
import { cn } from "../lib/utils";
import { Button } from "./button";
import { EditIcon, PlusIcon, StudyIcon, SyncIcon, TrashIcon } from "./icons";

export interface FilteredDeckSectionItem extends FilteredDeck {
  readonly counts: {
    readonly newCount: number;
    readonly learnCount: number;
    readonly dueCount: number;
    readonly totalDue: number;
  };
  readonly totalCards: number;
  readonly waitingLearningCount?: number;
}

export interface FilteredDecksSectionProps {
  readonly filteredDecks: readonly FilteredDeckSectionItem[];
  readonly busy?: boolean;
  readonly onNewFilteredDeck: () => void;
  readonly onStudyFilteredDeck: (filteredDeckId: string) => void;
  readonly onRebuildFilteredDeck: (filteredDeckId: string) => Promise<void> | void;
  readonly onEmptyFilteredDeck: (filteredDeckId: string) => Promise<void> | void;
  readonly onEditFilteredDeck: (filteredDeck: FilteredDeckSectionItem) => void;
  readonly onDeleteFilteredDeck: (filteredDeckId: string) => Promise<void> | void;
}

export function FilteredDecksSection({
  filteredDecks,
  busy = false,
  onNewFilteredDeck,
  onStudyFilteredDeck,
  onRebuildFilteredDeck,
  onEmptyFilteredDeck,
  onEditFilteredDeck,
  onDeleteFilteredDeck,
}: FilteredDecksSectionProps) {
  const [confirmDeleteDeck, setConfirmDeleteDeck] = useState<FilteredDeckSectionItem | null>(null);
  const [workingId, setWorkingId] = useState<string | null>(null);
  const deleteDialogRef = useRef<HTMLDivElement | null>(null);
  const isDeletingConfirmTarget = confirmDeleteDeck !== null && workingId === confirmDeleteDeck.id;

  useModalFocusTrap({
    open: confirmDeleteDeck !== null,
    containerRef: deleteDialogRef,
    onClose: () => {
      if (!isDeletingConfirmTarget) {
        setConfirmDeleteDeck(null);
      }
    },
  });

  async function runAction(id: string, fn: () => Promise<void> | void) {
    setWorkingId(id);
    try {
      await fn();
    } finally {
      setWorkingId(null);
    }
  }

  return (
    <section
      aria-labelledby="filtered-decks-heading"
      data-testid="filtered-decks-section"
      className="mt-6 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="filtered-decks-heading" className="text-lg font-semibold tracking-tight">
            Filtered Decks
          </h2>
          <p className="text-xs text-muted-foreground">
            Search-backed study sessions that pull Cards temporarily without changing their Home
            Decks.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          data-testid="new-filtered-deck-button"
          onClick={onNewFilteredDeck}
          className="min-h-11"
        >
          <PlusIcon className="h-4 w-4" />
          <span>New Filtered Deck</span>
        </Button>
      </div>

      {filteredDecks.length === 0 ? (
        <div
          data-testid="filtered-decks-empty"
          className="rounded-xl border border-dashed border-border bg-card/40 px-4 py-5 text-sm text-muted-foreground"
        >
          No Filtered Decks yet. Create one for focused exam cramming, review ahead, or tag drills,
          or save any search from the Browser.
        </div>
      ) : (
        <div className="rounded-xl border border-border bg-card text-card-foreground shadow-xs">
          <ul className="divide-y divide-border" aria-label="Filtered Decks">
            {filteredDecks.map((fd) => {
              const rowBusy = busy || workingId === fd.id;
              const eligibleCount = fd.counts.totalDue + (fd.waitingLearningCount ?? 0);
              const heldCount = Math.max(0, fd.totalCards - eligibleCount);
              const filterSummary = fd.filters
                .map((f, idx) =>
                  fd.filters.length > 1
                    ? `Filter ${idx + 1}: ${f.search || "(all)"}`
                    : f.search || "(all active Cards)",
                )
                .join("  ·  ");

              return (
                <li
                  key={fd.id}
                  data-testid={`filtered-deck-row-${fd.id}`}
                  className="flex flex-col gap-3 px-4 py-3.5 transition-colors hover:bg-accent/30 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onStudyFilteredDeck(fd.id)}
                        className="truncate text-left font-medium text-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {fd.name}
                      </button>
                      <span
                        data-testid={`filtered-deck-mode-badge-${fd.id}`}
                        className={cn(
                          "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold",
                          fd.reschedule
                            ? "bg-primary/15 text-primary"
                            : "bg-amber-500/15 text-amber-700 dark:text-amber-300",
                        )}
                      >
                        {fd.reschedule ? "Reschedule" : "Cram"}
                      </span>
                      <span
                        data-testid={`filtered-deck-remaining-${fd.id}`}
                        className="rounded-md bg-secondary px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-secondary-foreground"
                      >
                        {fd.totalCards} {fd.totalCards === 1 ? "Card" : "Cards"}
                      </span>
                      {heldCount > 0 ? (
                        <span
                          data-testid={`filtered-deck-held-${fd.id}`}
                          className="rounded-md bg-muted px-2 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground"
                        >
                          {eligibleCount} eligible · {heldCount} buried or suspended
                        </span>
                      ) : null}
                    </div>
                    <p
                      className="truncate font-mono text-xs text-muted-foreground"
                      title={filterSummary}
                    >
                      {filterSummary}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      disabled={rowBusy || eligibleCount === 0}
                      data-testid={`filtered-deck-study-${fd.id}`}
                      onClick={() => onStudyFilteredDeck(fd.id)}
                      className="min-h-10"
                    >
                      <StudyIcon className="h-3.5 w-3.5" />
                      <span>Study</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={rowBusy}
                      data-testid={`filtered-deck-rebuild-${fd.id}`}
                      onClick={() => void runAction(fd.id, () => onRebuildFilteredDeck(fd.id))}
                      className="min-h-10"
                    >
                      <SyncIcon className="h-3.5 w-3.5" />
                      <span>Rebuild</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={rowBusy || fd.totalCards === 0}
                      data-testid={`filtered-deck-empty-${fd.id}`}
                      onClick={() => void runAction(fd.id, () => onEmptyFilteredDeck(fd.id))}
                      className="min-h-10"
                    >
                      Empty
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={rowBusy}
                      aria-label={`Edit ${fd.name}`}
                      data-testid={`filtered-deck-edit-${fd.id}`}
                      onClick={() => onEditFilteredDeck(fd)}
                      className="min-h-10"
                    >
                      <EditIcon className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">Edit</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={rowBusy}
                      aria-label={`Delete ${fd.name}`}
                      data-testid={`filtered-deck-delete-${fd.id}`}
                      onClick={() => setConfirmDeleteDeck(fd)}
                      className="min-h-10 text-destructive-text hover:bg-destructive/10 hover:text-destructive-text"
                    >
                      <TrashIcon className="h-3.5 w-3.5" />
                      <span className="sr-only sm:not-sr-only">Delete</span>
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {confirmDeleteDeck ? (
        <div
          ref={deleteDialogRef}
          role="dialog"
          aria-modal="true"
          tabIndex={-1}
          aria-labelledby="delete-filtered-deck-title"
          data-testid="delete-filtered-deck-confirm"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-md space-y-4 rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl">
            <h3 id="delete-filtered-deck-title" className="text-base font-semibold">
              Delete Filtered Deck &ldquo;{confirmDeleteDeck.name}&rdquo;?
            </h3>
            <p className="text-sm text-muted-foreground">
              All {confirmDeleteDeck.totalCards} pulled{" "}
              {confirmDeleteDeck.totalCards === 1 ? "Card" : "Cards"} will return losslessly to{" "}
              {confirmDeleteDeck.totalCards === 1 ? "its Home Deck" : "their Home Decks"} with
              scheduling intact.
            </p>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={workingId === confirmDeleteDeck.id}
                onClick={() => setConfirmDeleteDeck(null)}
                className="min-h-11"
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={workingId === confirmDeleteDeck.id}
                data-testid="confirm-delete-filtered-deck-button"
                onClick={() => {
                  const targetId = confirmDeleteDeck.id;
                  void runAction(targetId, async () => {
                    await onDeleteFilteredDeck(targetId);
                    setConfirmDeleteDeck(null);
                  });
                }}
                className="min-h-11"
              >
                Delete Filtered Deck
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
