import { useRef } from "react";
import {
  type CardInfoDetails,
  type CardInfoReviewRow,
  CardSchedulingInfoPanel,
} from "./card-scheduling-info-panel";
import { XIcon } from "./icons";
import { Modal } from "./modal";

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

  return (
    <Modal
      open={open}
      onClose={onClose}
      ariaLabelledBy="card-info-dialog-title"
      initialFocusRef={closeBtnRef}
      overlayClassName="p-3 sm:p-6"
      backdropLabel="Close Card Info backdrop"
      className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-card text-card-foreground shadow-2xl"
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
            className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive-text"
          >
            {error}
          </div>
        ) : info ? (
          <CardSchedulingInfoPanel info={info} />
        ) : null}
      </div>
    </Modal>
  );
}
