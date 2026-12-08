import type { RescheduleMode, StudyDay } from "@openstudy/domain";
import { useEffect, useRef, useState } from "react";
import { useModalFocusTrap } from "../lib/focus-trap";
import { Button } from "./button";
import { XIcon } from "./icons";
import { ScrollRegion } from "./scroll-region";

export interface DeckPresetRescheduleSampleRow {
  readonly cardId: string;
  readonly homeDeckId: string;
  readonly deckPath: string;
  readonly notePreview: string;
  readonly oldDueDay: StudyDay | null;
  readonly newDueDay: StudyDay | null;
  readonly shiftDays: number | null;
  readonly oldIntervalDays: number | null;
  readonly newIntervalDays: number | null;
}

export interface DeckPresetReschedulePreviewSummary {
  readonly presetId: string;
  readonly mode: RescheduleMode;
  readonly studyDay: StudyDay;
  readonly totalEvaluatedCount: number;
  readonly affectedCount: number;
  readonly movedEarlierCount: number;
  readonly movedLaterCount: number;
  readonly becameDueTodayOrOverdueCount: number;
  readonly unchangedDueDateCount: number;
  readonly averageShiftDays: number;
  readonly sampleChanges: readonly DeckPresetRescheduleSampleRow[];
}

export interface DeckPresetRescheduleDialogProps {
  readonly open: boolean;
  readonly presetId: string;
  readonly presetName: string;
  readonly defaultMode: RescheduleMode;
  readonly hasUnsavedChanges?: boolean;
  readonly onClose: () => void;
  readonly onPreview: (input: {
    readonly presetId: string;
    readonly mode: RescheduleMode;
  }) => Promise<DeckPresetReschedulePreviewSummary>;
  readonly onApply: (input: {
    readonly presetId: string;
    readonly mode: RescheduleMode;
  }) => Promise<{ readonly affectedCount: number }>;
}

function formatShiftDays(shiftDays: number | null): string {
  if (shiftDays === null || shiftDays === 0) {
    return "0d";
  }
  return shiftDays > 0 ? `+${shiftDays}d` : `${shiftDays}d`;
}

export function DeckPresetRescheduleDialog({
  open,
  presetId,
  presetName,
  defaultMode,
  hasUnsavedChanges = false,
  onClose,
  onPreview,
  onApply,
}: DeckPresetRescheduleDialogProps) {
  const [mode, setMode] = useState<RescheduleMode>(defaultMode);
  const [preview, setPreview] = useState<DeckPresetReschedulePreviewSummary | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setMode(defaultMode);
      setError(null);
    }
  }, [open, defaultMode]);

  useEffect(() => {
    if (!open) {
      return;
    }
    let cancelled = false;
    setLoadingPreview(true);
    setError(null);
    void onPreview({ presetId, mode })
      .then((result) => {
        if (!cancelled) {
          setPreview(result);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setPreview(null);
          setError(err instanceof Error ? err.message : "Could not load reschedule preview.");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingPreview(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [open, presetId, mode, onPreview]);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap({
    open,
    containerRef: dialogRef,
    onClose: () => {
      if (!applying) {
        onClose();
      }
    },
  });

  if (!open) {
    return null;
  }

  async function handleConfirmApply() {
    setApplying(true);
    setError(null);
    try {
      await onApply({ presetId, mode });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reschedule Cards.");
    } finally {
      setApplying(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close reschedule dialog backdrop"
        onClick={() => {
          if (!applying) onClose();
        }}
        className="fixed inset-0 bg-black/50"
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="reschedule-dialog-title"
        className="relative z-10 flex max-h-[90vh] w-full max-w-2xl flex-col rounded-xl border border-border bg-card text-card-foreground shadow-xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
          <div>
            <h2 id="reschedule-dialog-title" className="text-lg font-semibold">
              Reschedule Cards — {presetName}
            </h2>
            <p className="text-xs text-muted-foreground">
              Opt-in bulk reschedule for active Cards assigned to this Deck Preset. Every updated
              Card records a <span className="font-mono">rescheduled</span> Review entry.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close dialog"
            disabled={applying}
            onClick={onClose}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {hasUnsavedChanges ? (
            <div
              role="alert"
              className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-sm text-foreground"
            >
              You have unsaved edits on this Deck Preset. Save the preset first so rescheduling uses
              your updated parameters.
            </div>
          ) : null}

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-foreground">Rescheduling strategy</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-background/60 p-3 text-sm">
                <input
                  type="radio"
                  name="reschedule-mode"
                  value="memory_state"
                  checked={mode === "memory_state"}
                  disabled={applying}
                  onChange={() => setMode("memory_state")}
                  className="mt-0.5 accent-primary"
                />
                <span>
                  <span className="block font-medium text-foreground">
                    Recompute from memory state
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    Uses current Stability, Difficulty, and last Review date. Best for desired
                    retention, max interval, Easy Days, or Exam Deadline changes.
                  </span>
                </span>
              </label>

              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-background/60 p-3 text-sm">
                <input
                  type="radio"
                  name="reschedule-mode"
                  value="replay_history"
                  checked={mode === "replay_history"}
                  disabled={applying}
                  onChange={() => setMode("replay_history")}
                  className="mt-0.5 accent-primary"
                />
                <span>
                  <span className="block font-medium text-foreground">Replay Review history</span>
                  <span className="block text-xs text-muted-foreground">
                    Replays non-undone rating Reviews with current FSRS weights to recompute memory
                    state and due dates.
                  </span>
                </span>
              </label>
            </div>
          </fieldset>

          {loadingPreview ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              Calculating affected Cards...
            </p>
          ) : preview ? (
            <div className="space-y-4" data-testid="reschedule-preview-summary">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-lg border border-border bg-background/60 p-3">
                  <div className="text-xs text-muted-foreground">Cards moving</div>
                  <div
                    data-testid="reschedule-affected-count"
                    className="mt-1 font-mono text-xl font-semibold text-foreground"
                  >
                    {preview.affectedCount}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    of {preview.totalEvaluatedCount} eligible
                  </div>
                </div>

                <div className="rounded-lg border border-border bg-background/60 p-3">
                  <div className="text-xs text-muted-foreground">Moved earlier</div>
                  <div className="mt-1 font-mono text-xl font-semibold text-foreground">
                    {preview.movedEarlierCount}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {preview.becameDueTodayOrOverdueCount} now due today/overdue
                  </div>
                </div>

                <div className="rounded-lg border border-border bg-background/60 p-3">
                  <div className="text-xs text-muted-foreground">Moved later</div>
                  <div className="mt-1 font-mono text-xl font-semibold text-foreground">
                    {preview.movedLaterCount}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {preview.unchangedDueDateCount} same due date
                  </div>
                </div>

                <div className="rounded-lg border border-border bg-background/60 p-3">
                  <div className="text-xs text-muted-foreground">Average shift</div>
                  <div className="mt-1 font-mono text-xl font-semibold text-foreground">
                    {preview.averageShiftDays > 0
                      ? `+${preview.averageShiftDays}d`
                      : `${preview.averageShiftDays}d`}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    Study Day {preview.studyDay}
                  </div>
                </div>
              </div>

              {preview.affectedCount === 0 ? (
                <p className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
                  No active Cards under this Deck Preset need rescheduling under the selected
                  strategy.
                </p>
              ) : (
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Sample due-date impact ({preview.sampleChanges.length} of{" "}
                    {preview.affectedCount})
                  </h3>
                  <ScrollRegion
                    aria-label="Sample due-date impact"
                    className="rounded-lg border border-border"
                  >
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-border bg-muted/40 text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2 font-medium">Card</th>
                          <th className="px-3 py-2 font-medium">Deck</th>
                          <th className="px-3 py-2 font-medium">Current due</th>
                          <th className="px-3 py-2 font-medium">New due</th>
                          <th className="px-3 py-2 text-right font-medium">Shift</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {preview.sampleChanges.map((row) => (
                          <tr key={row.cardId}>
                            <td className="max-w-[180px] truncate px-3 py-2 font-medium text-foreground">
                              {row.notePreview}
                            </td>
                            <td className="max-w-[150px] truncate px-3 py-2 text-muted-foreground">
                              {row.deckPath}
                            </td>
                            <td className="px-3 py-2 font-mono text-muted-foreground">
                              {row.oldDueDay ?? "—"}
                            </td>
                            <td className="px-3 py-2 font-mono text-foreground">
                              {row.newDueDay ?? "—"}
                            </td>
                            <td className="px-3 py-2 text-right font-mono text-foreground">
                              {formatShiftDays(row.shiftDays)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </ScrollRegion>
                </div>
              )}
            </div>
          ) : null}

          {error ? (
            <div
              role="alert"
              className="rounded-lg border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive-text"
            >
              {error}
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-3.5">
          <Button type="button" variant="outline" disabled={applying} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={
              applying ||
              loadingPreview ||
              hasUnsavedChanges ||
              !preview ||
              preview.affectedCount === 0
            }
            onClick={() => void handleConfirmApply()}
          >
            {applying
              ? "Rescheduling..."
              : `Reschedule ${preview?.affectedCount ?? 0} ${preview?.affectedCount === 1 ? "Card" : "Cards"}`}
          </Button>
        </div>
      </div>
    </div>
  );
}
