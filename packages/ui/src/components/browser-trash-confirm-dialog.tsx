import { useEffect } from "react";
import { Button } from "./button";
import { AlertTriangleIcon } from "./icons";

export interface BrowserTrashConfirmDialogProps {
  readonly open: boolean;
  readonly mode: "cards" | "notes";
  readonly selectedRowCount: number;
  readonly affectedNoteCount: number;
  readonly totalAffectedCardCount: number;
  readonly partialSiblingNoteCount: number;
  readonly unselectedSiblingCardCount: number;
  readonly busy?: boolean;
  readonly error?: string | null;
  readonly onClose: () => void;
  readonly onConfirm: () => Promise<void> | void;
}

export function BrowserTrashConfirmDialog({
  open,
  mode,
  selectedRowCount,
  affectedNoteCount,
  totalAffectedCardCount,
  partialSiblingNoteCount,
  unselectedSiblingCardCount,
  busy = false,
  error = null,
  onClose,
  onConfirm,
}: BrowserTrashConfirmDialogProps) {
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
        aria-labelledby="browser-trash-confirm-title"
        data-testid="browser-trash-confirm-dialog"
        className="relative z-10 w-full max-w-md rounded-2xl border border-border bg-card p-6 text-card-foreground shadow-xl"
      >
        <h2 id="browser-trash-confirm-title" className="text-lg font-semibold tracking-tight">
          Move {affectedNoteCount} {affectedNoteCount === 1 ? "Note" : "Notes"} to Trash?
        </h2>
        <p className="mt-1.5 text-sm text-muted-foreground">
          {mode === "cards" ? (
            <>
              You selected{" "}
              <strong className="text-foreground">
                {selectedRowCount} {selectedRowCount === 1 ? "Card" : "Cards"}
              </strong>{" "}
              belonging to{" "}
              <strong className="text-foreground">
                {affectedNoteCount} {affectedNoteCount === 1 ? "Note" : "Notes"}
              </strong>{" "}
              ({totalAffectedCardCount} total {totalAffectedCardCount === 1 ? "Card" : "Cards"}).
              You can restore them from Trash before scheduled permanent purge.
            </>
          ) : (
            <>
              Moving{" "}
              <strong className="text-foreground">
                {affectedNoteCount} {affectedNoteCount === 1 ? "Note" : "Notes"}
              </strong>{" "}
              ({totalAffectedCardCount} {totalAffectedCardCount === 1 ? "Card" : "Cards"}) to Trash.
              You can restore them from Trash before scheduled permanent purge.
            </>
          )}
        </p>

        {mode === "cards" && partialSiblingNoteCount > 0 ? (
          <div
            role="alert"
            data-testid="browser-partial-sibling-warning"
            className="mt-4 flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-200"
          >
            <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-semibold">Partial Sibling selection</p>
              <p className="mt-0.5">
                {partialSiblingNoteCount}{" "}
                {partialSiblingNoteCount === 1 ? "Note has" : "Notes have"}{" "}
                <strong>
                  {unselectedSiblingCardCount} unselected Sibling{" "}
                  {unselectedSiblingCardCount === 1 ? "Card" : "Cards"}
                </strong>{" "}
                that will also be moved to Trash because Trash removes the entire Note.
              </p>
            </div>
          </div>
        ) : null}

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
            data-testid="browser-trash-confirm"
            onClick={() => void onConfirm()}
          >
            {busy ? "Moving…" : "Move to Trash"}
          </Button>
        </div>
      </div>
    </div>
  );
}
