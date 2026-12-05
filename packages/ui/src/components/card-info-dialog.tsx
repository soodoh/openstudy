import { useEffect, useRef } from "react";
import {
  type CardInfoDetails,
  type CardInfoReviewRow,
  CardSchedulingInfoPanel,
} from "./card-scheduling-info-panel";
import { XIcon } from "./icons";

export type { CardInfoDetails, CardInfoReviewRow };

export interface CardInfoDialogProps {
  readonly open: boolean;
  readonly loading?: boolean;
  readonly error?: string | null;
  readonly info: CardInfoDetails | null;
  readonly onClose: () => void;
}

export function CardInfoDialog({
  open,
  loading = false,
  error = null,
  info,
  onClose,
}: CardInfoDialogProps) {
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    closeBtnRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6">
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close Card Info backdrop"
        onClick={onClose}
        className="fixed inset-0 bg-black/50"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="card-info-dialog-title"
        className="relative z-10 flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-card text-card-foreground shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
          <h2 id="card-info-dialog-title" className="text-lg font-semibold tracking-tight">
            Card Info
          </h2>
          <button
            ref={closeBtnRef}
            type="button"
            aria-label="Close Card Info"
            onClick={onClose}
            className="inline-flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          {loading ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Loading Card Info…</p>
          ) : error ? (
            <div
              role="alert"
              className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
            >
              {error}
            </div>
          ) : info ? (
            <CardSchedulingInfoPanel info={info} />
          ) : null}
        </div>
      </div>
    </div>
  );
}
