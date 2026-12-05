import type { DeckOverrides, DeckPreset, StudyDay } from "@openstudy/domain";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "./button";
import { XIcon } from "./icons";

export interface DeckOverridesTarget {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly presetId: string;
  readonly overrides?: DeckOverrides;
  readonly hasChildren: boolean;
}

export interface DeckOverridesDialogProps {
  readonly open: boolean;
  readonly deck: DeckOverridesTarget | null;
  readonly descendantCount: number;
  readonly presets: readonly DeckPreset[];
  readonly currentStudyDay: StudyDay;
  readonly onClose: () => void;
  readonly onSave: (input: {
    readonly deckId: string;
    readonly presetId: string;
    readonly overrides: DeckOverrides;
  }) => Promise<void> | void;
  readonly onApplyPresetToSubdecks?: (input: {
    readonly deckId: string;
    readonly presetId: string;
  }) => Promise<void> | void;
}

type DailyLimitScope = "none" | "today" | "permanent";

function deriveInitialOverridesState(
  deck: DeckOverridesTarget | null,
  currentStudyDay: StudyDay,
): {
  readonly presetId: string;
  readonly limitScope: DailyLimitScope;
  readonly newPerDayInput: string;
  readonly reviewsPerDayInput: string;
  readonly desiredRetentionInput: string;
} {
  if (!deck) {
    return {
      presetId: "",
      limitScope: "none",
      newPerDayInput: "",
      reviewsPerDayInput: "",
      desiredRetentionInput: "",
    };
  }
  const overrides = deck.overrides ?? {};
  const limits = overrides.dailyLimits;
  let limitScope: DailyLimitScope = "none";
  let newPerDayInput = "";
  let reviewsPerDayInput = "";

  if (
    limits &&
    ((limits.newPerDay !== undefined && limits.newPerDay !== null) ||
      (limits.reviewsPerDay !== undefined && limits.reviewsPerDay !== null))
  ) {
    if (limits.studyDay) {
      if (limits.studyDay === currentStudyDay) {
        limitScope = "today";
        newPerDayInput =
          limits.newPerDay !== undefined && limits.newPerDay !== null
            ? String(limits.newPerDay)
            : "";
        reviewsPerDayInput =
          limits.reviewsPerDay !== undefined && limits.reviewsPerDay !== null
            ? String(limits.reviewsPerDay)
            : "";
      }
    } else {
      limitScope = "permanent";
      newPerDayInput =
        limits.newPerDay !== undefined && limits.newPerDay !== null ? String(limits.newPerDay) : "";
      reviewsPerDayInput =
        limits.reviewsPerDay !== undefined && limits.reviewsPerDay !== null
          ? String(limits.reviewsPerDay)
          : "";
    }
  }

  return {
    presetId: deck.presetId,
    limitScope,
    newPerDayInput,
    reviewsPerDayInput,
    desiredRetentionInput:
      overrides.desiredRetention !== undefined && overrides.desiredRetention !== null
        ? String(overrides.desiredRetention)
        : "",
  };
}

export function DeckOverridesDialog({
  open,
  deck,
  descendantCount,
  presets,
  currentStudyDay,
  onClose,
  onSave,
  onApplyPresetToSubdecks,
}: DeckOverridesDialogProps) {
  const initial = deriveInitialOverridesState(deck, currentStudyDay);
  const [presetId, setPresetId] = useState(initial.presetId);
  const [limitScope, setLimitScope] = useState<DailyLimitScope>(initial.limitScope);
  const [newPerDayInput, setNewPerDayInput] = useState(initial.newPerDayInput);
  const [reviewsPerDayInput, setReviewsPerDayInput] = useState(initial.reviewsPerDayInput);
  const [desiredRetentionInput, setDesiredRetentionInput] = useState(initial.desiredRetentionInput);
  const [submitting, setSubmitting] = useState(false);
  const [applyingSubdecks, setApplyingSubdecks] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const deckId = deck?.id ?? null;
  const latestDeckRef = useRef<DeckOverridesTarget | null>(deck);
  latestDeckRef.current = deck;

  // Reset dialog form state only when opened or switched to a different Deck,
  // preserving unsaved override edits and inline status feedback across parent overview refreshes.
  useEffect(() => {
    const target = latestDeckRef.current;
    if (!open || !deckId || !target) {
      return;
    }
    const next = deriveInitialOverridesState(target, currentStudyDay);
    setPresetId(next.presetId);
    setLimitScope(next.limitScope);
    setNewPerDayInput(next.newPerDayInput);
    setReviewsPerDayInput(next.reviewsPerDayInput);
    setDesiredRetentionInput(next.desiredRetentionInput);
    setStatusMessage(null);
    setErrorMessage(null);
  }, [open, deckId, currentStudyDay]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !submitting && !applyingSubdecks) {
        onClose();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open, submitting, applyingSubdecks, onClose]);

  const selectedPreset = useMemo(
    () => presets.find((p) => p.id === presetId) ?? presets[0] ?? null,
    [presets, presetId],
  );

  if (!open || !deck) {
    return null;
  }

  const busy = submitting || applyingSubdecks;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!deck) {
      return;
    }
    setErrorMessage(null);
    setStatusMessage(null);

    let dailyLimits: DeckOverrides["dailyLimits"] = null;
    if (limitScope !== "none") {
      const hasNew = newPerDayInput.trim().length > 0;
      const hasReviews = reviewsPerDayInput.trim().length > 0;
      if (!hasNew && !hasReviews) {
        setErrorMessage(
          "Enter at least one daily limit override, or choose 'Use preset defaults'.",
        );
        return;
      }
      const parsedNew = hasNew ? Number(newPerDayInput.trim()) : null;
      const parsedReviews = hasReviews ? Number(reviewsPerDayInput.trim()) : null;
      if (parsedNew !== null && (!Number.isInteger(parsedNew) || parsedNew < 0)) {
        setErrorMessage("New cards / day override must be a non-negative integer.");
        return;
      }
      if (parsedReviews !== null && (!Number.isInteger(parsedReviews) || parsedReviews < 0)) {
        setErrorMessage("Reviews / day override must be a non-negative integer.");
        return;
      }
      dailyLimits = {
        ...(parsedNew !== null ? { newPerDay: parsedNew } : {}),
        ...(parsedReviews !== null ? { reviewsPerDay: parsedReviews } : {}),
        studyDay: limitScope === "today" ? currentStudyDay : null,
      };
    }

    let desiredRetention: number | null = null;
    if (desiredRetentionInput.trim().length > 0) {
      const parsedRetention = Number(desiredRetentionInput.trim());
      if (!Number.isFinite(parsedRetention) || parsedRetention < 0.7 || parsedRetention > 0.99) {
        setErrorMessage("Desired retention override must be between 0.70 and 0.99.");
        return;
      }
      desiredRetention = parsedRetention;
    }

    // Preserve any existing Exam Deadline override untouched (#53 compatibility)
    const nextOverrides: DeckOverrides = {
      ...(deck.overrides?.examDeadline !== undefined
        ? { examDeadline: deck.overrides.examDeadline }
        : {}),
      ...(dailyLimits !== null ? { dailyLimits } : {}),
      ...(desiredRetention !== null ? { desiredRetention } : {}),
    };

    setSubmitting(true);
    try {
      await onSave({
        deckId: deck.id,
        presetId,
        overrides: nextOverrides,
      });
      onClose();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not save Deck settings.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleApplyToSubdecks() {
    if (!deck || !onApplyPresetToSubdecks) {
      return;
    }
    setErrorMessage(null);
    setStatusMessage(null);
    setApplyingSubdecks(true);
    try {
      await onApplyPresetToSubdecks({
        deckId: deck.id,
        presetId,
      });
      setStatusMessage(
        `Applied "${selectedPreset?.name ?? "selected preset"}" to ${deck.name} and ${descendantCount} ${descendantCount === 1 ? "subdeck" : "subdecks"}.`,
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not apply preset to subdecks.");
    } finally {
      setApplyingSubdecks(false);
    }
  }

  function handleClearOverrides() {
    setLimitScope("none");
    setNewPerDayInput("");
    setReviewsPerDayInput("");
    setDesiredRetentionInput("");
    setErrorMessage(null);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close deck preset dialog backdrop"
        onClick={() => {
          if (!busy) onClose();
        }}
        className="fixed inset-0 bg-black/50"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="deck-overrides-title"
        className="relative z-10 flex max-h-[90vh] w-full max-w-lg flex-col rounded-xl border border-border bg-card text-card-foreground shadow-xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <h2 id="deck-overrides-title" className="truncate text-lg font-semibold">
              Deck Preset &amp; Overrides
            </h2>
            <p className="truncate font-mono text-xs text-muted-foreground">{deck.path}</p>
          </div>
          <button
            type="button"
            aria-label="Close dialog"
            disabled={busy}
            onClick={onClose}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {/* Deck Preset Assignment */}
          <div className="space-y-2.5">
            <label
              htmlFor="deck-overrides-preset-select"
              className="block text-sm font-medium text-foreground"
            >
              Deck Preset
            </label>
            <select
              id="deck-overrides-preset-select"
              disabled={busy}
              value={presetId}
              onChange={(event) => setPresetId(event.target.value)}
              className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {presets.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.name}
                  {preset.isDefault ? " (Default)" : ""}
                </option>
              ))}
            </select>

            {selectedPreset ? (
              <p className="text-xs text-muted-foreground">
                Preset defaults: {selectedPreset.config.newPerDay} new/day ·{" "}
                {selectedPreset.config.reviewsPerDay} reviews/day ·{" "}
                {Math.round(selectedPreset.config.desiredRetention * 100)}% desired retention
              </p>
            ) : null}

            {deck.hasChildren && onApplyPresetToSubdecks ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2.5">
                <span className="text-xs text-muted-foreground">
                  Reassign this Deck and all {descendantCount}{" "}
                  {descendantCount === 1 ? "subdeck" : "subdecks"} to this preset.
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => void handleApplyToSubdecks()}
                >
                  {applyingSubdecks ? "Applying..." : "Apply preset to subdecks"}
                </Button>
              </div>
            ) : null}
          </div>

          {/* Daily Limit Overrides */}
          <fieldset className="space-y-3 border-t border-border pt-4">
            <div className="flex items-center justify-between gap-2">
              <legend className="text-sm font-semibold text-foreground">
                Daily Limit Overrides
              </legend>
              <button
                type="button"
                disabled={busy}
                onClick={handleClearOverrides}
                className="text-xs font-medium text-primary hover:underline"
              >
                Clear overrides
              </button>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="deck-overrides-limit-scope"
                className="block text-xs font-medium text-muted-foreground"
              >
                Override duration
              </label>
              <select
                id="deck-overrides-limit-scope"
                disabled={busy}
                value={limitScope}
                onChange={(event) => setLimitScope(event.target.value as DailyLimitScope)}
                className="w-full min-h-10 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="none">Use preset defaults (no override)</option>
                <option value="today">Today only ({currentStudyDay})</option>
                <option value="permanent">Permanent for this Deck</option>
              </select>
            </div>

            {limitScope !== "none" ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label
                    htmlFor="deck-overrides-new-per-day"
                    className="block text-xs font-medium text-foreground"
                  >
                    New cards / day override
                  </label>
                  <input
                    id="deck-overrides-new-per-day"
                    type="number"
                    min={0}
                    step={1}
                    disabled={busy}
                    placeholder={String(selectedPreset?.config.newPerDay ?? 20)}
                    value={newPerDayInput}
                    onChange={(event) => setNewPerDayInput(event.target.value)}
                    className="w-full min-h-10 rounded-md border border-input bg-background px-3 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="deck-overrides-reviews-per-day"
                    className="block text-xs font-medium text-foreground"
                  >
                    Reviews / day override
                  </label>
                  <input
                    id="deck-overrides-reviews-per-day"
                    type="number"
                    min={0}
                    step={1}
                    disabled={busy}
                    placeholder={String(selectedPreset?.config.reviewsPerDay ?? 200)}
                    value={reviewsPerDayInput}
                    onChange={(event) => setReviewsPerDayInput(event.target.value)}
                    className="w-full min-h-10 rounded-md border border-input bg-background px-3 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </div>
              </div>
            ) : null}
          </fieldset>

          {/* Desired Retention Override */}
          <div className="space-y-1.5 border-t border-border pt-4">
            <label
              htmlFor="deck-overrides-desired-retention"
              className="block text-sm font-medium text-foreground"
            >
              Desired retention override (optional, 0.70–0.99)
            </label>
            <input
              id="deck-overrides-desired-retention"
              type="number"
              min={0.7}
              max={0.99}
              step={0.01}
              disabled={busy}
              placeholder={`Use preset (${selectedPreset?.config.desiredRetention ?? 0.9})`}
              value={desiredRetentionInput}
              onChange={(event) => setDesiredRetentionInput(event.target.value)}
              className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <p className="text-xs text-muted-foreground">
              Leave blank to inherit desired retention from the assigned Deck Preset.
            </p>
          </div>

          {statusMessage ? (
            <div
              role="status"
              aria-live="polite"
              data-testid="deck-overrides-status"
              className="rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm text-foreground"
            >
              {statusMessage}
            </div>
          ) : null}

          {errorMessage ? (
            <div
              role="alert"
              data-testid="deck-overrides-error"
              className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              {errorMessage}
            </div>
          ) : null}

          <div className="flex justify-end gap-2 border-t border-border pt-4">
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {submitting ? "Saving..." : "Save Deck settings"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
