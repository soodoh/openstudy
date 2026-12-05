import { useEffect, useState } from "react";
import { Button } from "./button";

export interface ResetCardsDialogSubmitPayload {
  readonly restoreNewPosition: boolean;
  readonly resetCounts: boolean;
}

export interface ResetCardsDialogProps {
  readonly open: boolean;
  readonly cardCount: number;
  readonly busy?: boolean;
  readonly error?: string | null;
  readonly onClose: () => void;
  readonly onConfirm: (payload: ResetCardsDialogSubmitPayload) => Promise<void> | void;
}

export function ResetCardsDialog({
  open,
  cardCount,
  busy = false,
  error = null,
  onClose,
  onConfirm,
}: ResetCardsDialogProps) {
  const [restoreNewPosition, setRestoreNewPosition] = useState(true);
  const [resetCounts, setResetCounts] = useState(false);

  useEffect(() => {
    if (open) {
      setRestoreNewPosition(true);
      setResetCounts(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, busy, onClose]);

  if (!open) {
    return null;
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        aria-label="Close dialog"
        disabled={busy}
        onClick={onClose}
        className="fixed inset-0 bg-black/50 backdrop-blur-xs"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="reset-cards-dialog-title"
        data-testid="reset-cards-dialog"
        className="relative z-10 w-full max-w-md rounded-2xl border border-border bg-card p-6 text-card-foreground shadow-xl"
      >
        <h2 id="reset-cards-dialog-title" className="text-lg font-semibold tracking-tight">
          {cardCount === 1 ? "Reset / Forget Card" : `Reset / Forget ${cardCount} Cards`}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Returns {cardCount === 1 ? "this Card" : `these ${cardCount} Cards`} back to{" "}
          <strong className="text-foreground">New</strong>, clearing FSRS memory parameters, due
          timing, and learning steps. All historical Reviews are preserved and a{" "}
          <code className="font-mono text-xs">manual</code> Review is logged.
        </p>

        <div className="mt-4 space-y-3">
          <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-muted/30 p-3 text-sm">
            <input
              type="checkbox"
              checked={restoreNewPosition}
              disabled={busy}
              data-testid="reset-cards-restore-position"
              onChange={(event) => setRestoreNewPosition(event.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-input"
            />
            <span>
              <span className="font-medium text-foreground">
                Restore original position (<code className="font-mono text-xs">newPosition</code>)
              </span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Uncheck to place {cardCount === 1 ? "the Card" : "these Cards"} at the end of the
                New queue.
              </span>
            </span>
          </label>

          <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-muted/30 p-3 text-sm">
            <input
              type="checkbox"
              checked={resetCounts}
              disabled={busy}
              data-testid="reset-cards-zero-counts"
              onChange={(event) => setResetCounts(event.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-input"
            />
            <span>
              <span className="font-medium text-foreground">
                Reset repetition and lapse counts (<code className="font-mono text-xs">reps</code> /{" "}
                <code className="font-mono text-xs">lapses</code>)
              </span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Zeroes reps and lapses on the Card without deleting historical Reviews.
              </span>
            </span>
          </label>
        </div>

        {error ? (
          <p role="alert" className="mt-3 text-xs font-medium text-destructive">
            {error}
          </p>
        ) : null}

        <div className="mt-5 flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={busy}
            data-testid="reset-cards-confirm"
            onClick={() => void onConfirm({ restoreNewPosition, resetCounts })}
          >
            {busy ? "Resetting…" : cardCount === 1 ? "Reset Card" : `Reset ${cardCount} Cards`}
          </Button>
        </div>
      </div>
    </div>
  );
}
