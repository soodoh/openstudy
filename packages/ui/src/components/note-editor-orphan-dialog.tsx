import type { OrphanConfirmationImpact } from "@openstudy/domain";
import { type RefObject, useEffect, useRef } from "react";
import { useIsomorphicLayoutEffect, useModalFocusTrap } from "../lib/focus-trap";
import { Button } from "./button";
import { AlertTriangleIcon } from "./icons";

export interface NoteEditorOrphanDialogProps {
  readonly idPrefix: string;
  readonly impact: OrphanConfirmationImpact;
  readonly submitting: boolean;
  readonly returnFocusRef?: RefObject<HTMLElement | null>;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

export function NoteEditorOrphanDialog({
  idPrefix,
  impact,
  submitting,
  returnFocusRef,
  onCancel,
  onConfirm,
}: NoteEditorOrphanDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const submittingRef = useRef(submitting);
  submittingRef.current = submitting;

  const previouslyFocusedRef = useRef<HTMLElement | null>(null);

  // Capture focus before useModalFocusTrap moves it into the dialog, avoiding overwriting
  // an already-captured element outside the dialog (e.g. on StrictMode remount).
  useIsomorphicLayoutEffect(() => {
    const candidate =
      returnFocusRef?.current ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    if (candidate && !dialogRef.current?.contains(candidate)) {
      previouslyFocusedRef.current = candidate;
    }
  }, [returnFocusRef]);

  // Restore focus in a passive effect cleanup so sibling NoteEditor controls have already
  // cleared `disabled={submitting}` during commitMutationEffects before `.focus()` runs.
  // createModalFocusStack drops nested restore targets while an outer modal stays open.
  useEffect(() => {
    return () => {
      const previouslyFocused = previouslyFocusedRef.current;
      if (
        previouslyFocused &&
        previouslyFocused !== document.body &&
        previouslyFocused.isConnected
      ) {
        previouslyFocused.focus();
      }
    };
  }, []);

  useModalFocusTrap({
    open: true,
    containerRef: dialogRef,
    closeOnEscape: true,
    yieldToAlertDialog: false,
    restoreFocus: false,
    onClose: () => {
      if (!submittingRef.current) {
        onCancel();
      }
    },
  });

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
      <button
        type="button"
        tabIndex={-1}
        aria-label="Cancel Orphaned Card confirmation"
        onClick={() => {
          if (!submitting) onCancel();
        }}
        className="fixed inset-0 bg-black/50"
      />
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        tabIndex={-1}
        aria-labelledby={`${idPrefix}-orphan-title`}
        data-testid="orphan-confirmation-dialog"
        className="relative z-10 w-full max-w-md space-y-4 rounded-xl border border-amber-500/40 bg-card p-5 text-card-foreground shadow-2xl"
      >
        <div className="flex items-start gap-3">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400">
            <AlertTriangleIcon className="h-5 w-5" />
          </span>
          <div className="space-y-1">
            <h3 id={`${idPrefix}-orphan-title`} className="text-base font-semibold">
              Move {impact.affectedCount} Orphaned {impact.affectedCount === 1 ? "Card" : "Cards"}{" "}
              to Trash?
            </h3>
            <p className="text-sm text-muted-foreground">
              Saving this edit will orphan the following active{" "}
              {impact.affectedCount === 1 ? "Card" : "Cards"} and move{" "}
              {impact.affectedCount === 1 ? "it" : "them"} to Trash. Restoring the trigger before
              permanent purge reactivates each Card with its FSRS Scheduling State intact.
            </p>
          </div>
        </div>

        <ul className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm">
          {impact.affectedCards.map((card) => (
            <li key={card.cardId} className="font-medium text-foreground">
              {card.templateName}
            </li>
          ))}
        </ul>

        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={submitting}
            className="min-h-10"
            onClick={onCancel}
          >
            Keep editing
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={submitting}
            className="min-h-10"
            onClick={onConfirm}
          >
            {submitting ? "Saving..." : "Confirm & move to Trash"}
          </Button>
        </div>
      </div>
    </div>
  );
}
