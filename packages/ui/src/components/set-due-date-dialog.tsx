import { parseSetDueDateSpec, type StudyDay } from "@openstudy/domain";
import { useEffect, useMemo, useRef, useState } from "react";
import { useModalFocusTrap } from "../lib/focus-trap";
import { Button } from "./button";

export interface SetDueDateDialogSubmitPayload {
  readonly minOffsetDays: number;
  readonly maxOffsetDays: number;
  readonly updateInterval: boolean;
}

export interface SetDueDateDialogProps {
  readonly open: boolean;
  readonly cardCount: number;
  readonly currentStudyDay?: StudyDay;
  readonly busy?: boolean;
  readonly error?: string | null;
  readonly onClose: () => void;
  readonly onConfirm: (payload: SetDueDateDialogSubmitPayload) => Promise<void> | void;
}

function addCalendarDays(studyDay: StudyDay, offsetDays: number): StudyDay {
  const parts = studyDay.split("-").map(Number);
  const year = parts[0] ?? 2026;
  const month = (parts[1] ?? 1) - 1;
  const day = parts[2] ?? 1;
  const dt = new Date(Date.UTC(year, month, day + offsetDays));
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function SetDueDateDialog({
  open,
  cardCount,
  currentStudyDay,
  busy = false,
  error = null,
  onClose,
  onConfirm,
}: SetDueDateDialogProps) {
  const [specInput, setSpecInput] = useState("0");
  const [alignIntervalCheckbox, setAlignIntervalCheckbox] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) {
      setSpecInput("0");
      setAlignIntervalCheckbox(false);
    }
  }, [open]);

  useModalFocusTrap({
    open,
    containerRef: dialogRef,
    onClose: () => {
      if (!busy) {
        onClose();
      }
    },
  });

  const parsed = useMemo(() => parseSetDueDateSpec(specInput), [specInput]);
  const effectiveUpdateInterval = parsed.ok
    ? parsed.value.updateInterval || alignIntervalCheckbox
    : alignIntervalCheckbox;

  if (!open) {
    return null;
  }

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!parsed.ok || busy || cardCount <= 0) {
      return;
    }
    void onConfirm({
      minOffsetDays: parsed.value.minOffsetDays,
      maxOffsetDays: parsed.value.maxOffsetDays,
      updateInterval: effectiveUpdateInterval,
    });
  };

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
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="set-due-date-dialog-title"
        data-testid="set-due-date-dialog"
        className="relative z-10 w-full max-w-md rounded-2xl border border-border bg-card p-6 text-card-foreground shadow-xl"
      >
        <h2 id="set-due-date-dialog-title" className="text-lg font-semibold tracking-tight">
          Set Due Date
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Manually schedule {cardCount} {cardCount === 1 ? "Card" : "Cards"} to a specific Study Day
          offset <code className="font-mono text-xs">N</code> or deterministic range{" "}
          <code className="font-mono text-xs">min-max</code>. Logs a{" "}
          <code className="font-mono text-xs">manual</code> Review.
        </p>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="set-due-date-spec-input" className="block text-sm font-medium">
              Study Day offset or range
            </label>
            <input
              id="set-due-date-spec-input"
              type="text"
              value={specInput}
              disabled={busy}
              placeholder="0, 5, 3-7, or 5!"
              data-testid="set-due-date-input"
              onChange={(event) => {
                const next = event.target.value;
                setSpecInput(next);
                if (next.trim().endsWith("!")) {
                  setAlignIntervalCheckbox(true);
                }
              }}
              className="flex min-h-11 w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <p className="text-xs text-muted-foreground">
              Examples: <code className="font-mono">0</code> (today),{" "}
              <code className="font-mono">7</code> (+7 days),{" "}
              <code className="font-mono">3-10</code> (deterministic spread),{" "}
              <code className="font-mono">7!</code> (align interval &amp; stability).
            </p>
          </div>

          <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-muted/30 p-3 text-sm">
            <input
              type="checkbox"
              checked={effectiveUpdateInterval}
              disabled={busy}
              data-testid="set-due-date-align-interval"
              onChange={(event) => {
                const checked = event.target.checked;
                setAlignIntervalCheckbox(checked);
                if (!checked && specInput.trim().endsWith("!")) {
                  setSpecInput(specInput.trim().slice(0, -1));
                }
              }}
              className="mt-0.5 h-4 w-4 rounded border-input"
            />
            <span>
              <span className="font-medium text-foreground">
                Align interval &amp; stability (<code className="font-mono text-xs">!</code> mode)
              </span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Updates each Card&apos;s scheduled interval and FSRS stability to match the new due
                date.
              </span>
            </span>
          </label>

          {!parsed.ok ? (
            <p
              role="alert"
              data-testid="set-due-date-validation-error"
              className="text-xs font-medium text-destructive-text"
            >
              {parsed.error}
            </p>
          ) : (
            <div
              data-testid="set-due-date-preview"
              className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground"
            >
              {parsed.value.minOffsetDays === parsed.value.maxOffsetDays ? (
                <span>
                  Target Study Day:{" "}
                  <strong className="font-mono text-foreground">
                    {currentStudyDay
                      ? addCalendarDays(currentStudyDay, parsed.value.minOffsetDays)
                      : `+${parsed.value.minOffsetDays}d`}
                  </strong>
                  {parsed.value.minOffsetDays === 0 ? " (Today)" : ""}
                </span>
              ) : (
                <span>
                  Deterministic per-Card spread across{" "}
                  <strong className="font-mono text-foreground">
                    {currentStudyDay
                      ? `${addCalendarDays(currentStudyDay, parsed.value.minOffsetDays)} .. ${addCalendarDays(currentStudyDay, parsed.value.maxOffsetDays)}`
                      : `+${parsed.value.minOffsetDays}d .. +${parsed.value.maxOffsetDays}d`}
                  </strong>
                  .
                </span>
              )}
              {effectiveUpdateInterval ? (
                <span className="mt-1 block text-foreground">
                  Interval &amp; stability will be aligned to the assigned due date.
                </span>
              ) : null}
            </div>
          )}

          {error ? (
            <p role="alert" className="text-xs font-medium text-destructive-text">
              {error}
            </p>
          ) : null}

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={busy || cardCount <= 0 || !parsed.ok}
              data-testid="set-due-date-confirm"
            >
              {busy ? "Scheduling…" : "Set Due Date"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
