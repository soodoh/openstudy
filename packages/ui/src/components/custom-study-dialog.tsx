import {
  buildCustomStudyFilteredDeckSpec,
  type CustomStudyCardStateFilter,
  type CustomStudyPresetKind,
  type DeckOverrides,
  type DeckPreset,
  type FilteredDeck,
  type FilteredDeckCramDelays,
  type FilteredDeckFilter,
  type StudyDay,
} from "@openstudy/domain";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { cn } from "../lib/utils";
import { Button } from "./button";
import type { FilteredDeckBuilderPreview } from "./filtered-deck-builder-dialog";
import { XIcon } from "./icons";

export interface CustomStudyDeckOption {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly presetId: string;
  readonly overrides: DeckOverrides;
}

export interface CustomStudyIncreaseLimitsPayload {
  readonly deckId: string;
  readonly newPerDay: number;
  readonly reviewsPerDay: number;
}

export interface CustomStudyCreateOrRebuildFilteredDeckPayload {
  readonly rebuildFilteredDeckId?: string;
  readonly name: string;
  readonly filters: readonly FilteredDeckFilter[];
  readonly reschedule: boolean;
  readonly cramDelays: FilteredDeckCramDelays;
}

export interface CustomStudyDialogProps {
  readonly open: boolean;
  readonly decks: readonly CustomStudyDeckOption[];
  readonly presets: readonly DeckPreset[];
  readonly existingFilteredDecks: readonly FilteredDeck[];
  readonly existingTags: readonly string[];
  readonly currentStudyDay: StudyDay;
  /** Pre-selected Deck ID (null/undefined when opened from Collection-wide "All caught up"). */
  readonly initialDeckId?: string | null;
  readonly onPreview?: (
    filters: readonly FilteredDeckFilter[],
    excludeFilteredDeckId?: string | null,
  ) => Promise<FilteredDeckBuilderPreview>;
  readonly onIncreaseTodayLimits: (payload: CustomStudyIncreaseLimitsPayload) => Promise<void>;
  readonly onCreateOrRebuildFilteredDeck: (
    payload: CustomStudyCreateOrRebuildFilteredDeckPayload,
  ) => Promise<void>;
  readonly onClose: () => void;
}

const PRESET_OPTIONS: readonly {
  readonly kind: CustomStudyPresetKind;
  readonly title: string;
  readonly description: string;
}[] = [
  {
    kind: "increase_today_limits",
    title: "Increase today's New / Review limits",
    description: "Add extra New or Review Cards to this Deck for today only and return to study.",
  },
  {
    kind: "review_forgotten",
    title: "Review forgotten cards",
    description: "Drill Cards you rated Again within the last N Study Days.",
  },
  {
    kind: "review_ahead",
    title: "Review ahead",
    description: "Study Cards due in the next N Study Days early with FSRS-6 rescheduling.",
  },
  {
    kind: "preview_new",
    title: "Preview new cards",
    description: "Preview New Cards in Cram mode without introducing them into FSRS scheduling.",
  },
  {
    kind: "study_by_state_or_tag",
    title: "Study by card state or Tag",
    description: "Build a focused Filtered Deck by Card state and included or excluded Tags.",
  },
];

function computeCurrentEffectiveLimits(
  deck: CustomStudyDeckOption | undefined,
  presets: readonly DeckPreset[],
  currentStudyDay: StudyDay,
): { readonly newPerDay: number; readonly reviewsPerDay: number } {
  const preset = presets.find((p) => p.id === deck?.presetId) ?? presets[0];
  let newPerDay = preset?.config.newPerDay ?? 20;
  let reviewsPerDay = preset?.config.reviewsPerDay ?? 200;

  const limits = deck?.overrides.dailyLimits;
  if (
    limits &&
    (limits.studyDay === null ||
      limits.studyDay === undefined ||
      limits.studyDay === currentStudyDay)
  ) {
    if (limits.newPerDay !== undefined && limits.newPerDay !== null) {
      newPerDay = limits.newPerDay;
    }
    if (limits.reviewsPerDay !== undefined && limits.reviewsPerDay !== null) {
      reviewsPerDay = limits.reviewsPerDay;
    }
  }
  return { newPerDay, reviewsPerDay };
}

export function CustomStudyDialog({
  open,
  decks,
  presets,
  existingFilteredDecks,
  existingTags,
  currentStudyDay,
  initialDeckId,
  onPreview,
  onIncreaseTodayLimits,
  onCreateOrRebuildFilteredDeck,
  onClose,
}: CustomStudyDialogProps) {
  const [preset, setPreset] = useState<CustomStudyPresetKind>("increase_today_limits");
  const [selectedDeckId, setSelectedDeckId] = useState<string>("");

  // Preset 1: Increase today's limits
  const [extraNew, setExtraNew] = useState("10");
  const [extraReviews, setExtraReviews] = useState("20");

  // Presets 2–4
  const [daysInput, setDaysInput] = useState("1");
  const [previewAddedDays, setPreviewAddedDays] = useState("");
  const [limitInput, setLimitInput] = useState("100");

  // Preset 5: Study by state or Tag
  const [cardState, setCardState] = useState<CustomStudyCardStateFilter>("due");
  const [includeTags, setIncludeTags] = useState<readonly string[]>([]);
  const [excludeTags, setExcludeTags] = useState<readonly string[]>([]);
  const [rescheduleOverride, setRescheduleOverride] = useState<boolean | null>(null);

  // Target Filtered Deck choice: create new vs rebuild existing
  const [targetExistingId, setTargetExistingId] = useState<string>("");
  const [customName, setCustomName] = useState<string>("");

  const [preview, setPreview] = useState<FilteredDeckBuilderPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) {
      return;
    }
    setPreset(initialDeckId ? "increase_today_limits" : "study_by_state_or_tag");
    setSelectedDeckId(initialDeckId ?? "");
    setExtraNew("10");
    setExtraReviews("20");
    setDaysInput("1");
    setPreviewAddedDays("");
    setLimitInput("100");
    setCardState("due");
    setIncludeTags([]);
    setExcludeTags([]);
    setRescheduleOverride(null);
    setTargetExistingId("");
    setCustomName("");
    setError(null);
    setPreview(null);
  }, [open, initialDeckId]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !submitting) {
        onClose();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open, submitting, onClose]);

  const activeDeck = useMemo(
    () =>
      decks.find((d) => d.id === selectedDeckId) ??
      (preset === "increase_today_limits" ? decks[0] : undefined),
    [decks, selectedDeckId, preset],
  );
  const effectiveLimits = useMemo(
    () => computeCurrentEffectiveLimits(activeDeck, presets, currentStudyDay),
    [activeDeck, presets, currentStudyDay],
  );

  // Scope path for presets 2-5: selected Deck path (or Collection-wide if empty)
  const scopeDeckPath = activeDeck?.path ?? null;

  const filteredDeckSpec = useMemo(() => {
    if (preset === "increase_today_limits") {
      return null;
    }
    const parsedLimit = Math.max(1, Math.min(9999, Number(limitInput) || 100));
    const parsedDays = Math.max(1, Math.min(365, Number(daysInput) || 1));

    switch (preset) {
      case "review_forgotten":
        return buildCustomStudyFilteredDeckSpec({
          preset: "review_forgotten",
          deckPath: scopeDeckPath,
          days: parsedDays,
          limit: parsedLimit,
          reschedule: rescheduleOverride ?? false,
        });
      case "review_ahead":
        return buildCustomStudyFilteredDeckSpec({
          preset: "review_ahead",
          deckPath: scopeDeckPath,
          days: parsedDays,
          limit: parsedLimit,
          reschedule: rescheduleOverride ?? true,
        });
      case "preview_new": {
        const added = Number(previewAddedDays.trim());
        return buildCustomStudyFilteredDeckSpec({
          preset: "preview_new",
          deckPath: scopeDeckPath,
          addedWithinDays: Number.isFinite(added) && added > 0 ? added : undefined,
          limit: parsedLimit,
        });
      }
      case "study_by_state_or_tag":
        return buildCustomStudyFilteredDeckSpec({
          preset: "study_by_state_or_tag",
          deckPath: scopeDeckPath,
          cardState,
          includeTags,
          excludeTags,
          limit: parsedLimit,
          reschedule: rescheduleOverride ?? cardState === "due",
        });
    }
  }, [
    preset,
    limitInput,
    daysInput,
    scopeDeckPath,
    rescheduleOverride,
    previewAddedDays,
    cardState,
    includeTags,
    excludeTags,
  ]);

  // Suggest rebuilding an existing matching Filtered Deck if one already shares the default name
  const matchingExistingFilteredDeck = useMemo(() => {
    if (!filteredDeckSpec) return null;
    return (
      existingFilteredDecks.find(
        (fd) => fd.name.trim().toLowerCase() === filteredDeckSpec.defaultName.trim().toLowerCase(),
      ) ?? null
    );
  }, [existingFilteredDecks, filteredDeckSpec]);

  useEffect(() => {
    if (matchingExistingFilteredDeck && targetExistingId === "") {
      setTargetExistingId(matchingExistingFilteredDeck.id);
    }
  }, [matchingExistingFilteredDeck, targetExistingId]);

  useEffect(() => {
    if (!open || !onPreview || !filteredDeckSpec) {
      setPreview(null);
      setPreviewLoading(false);
      return;
    }

    let cancelled = false;
    setPreviewLoading(true);
    const excludeId = targetExistingId && targetExistingId !== "__new__" ? targetExistingId : null;
    const timer = setTimeout(() => {
      void onPreview(filteredDeckSpec.filters, excludeId)
        .then((res) => {
          if (!cancelled) {
            setPreview(res);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setPreview(null);
          }
        })
        .finally(() => {
          if (!cancelled) {
            setPreviewLoading(false);
          }
        });
    }, 150);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, onPreview, filteredDeckSpec, targetExistingId]);

  if (!open) {
    return null;
  }

  function toggleTagSelection(tag: string, target: "include" | "exclude") {
    if (target === "include") {
      setIncludeTags((prev) =>
        prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag],
      );
      setExcludeTags((prev) => prev.filter((t) => t !== tag));
    } else {
      setExcludeTags((prev) =>
        prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag],
      );
      setIncludeTags((prev) => prev.filter((t) => t !== tag));
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (preset === "increase_today_limits") {
        if (!activeDeck) {
          setError("Select a Deck to increase today's limits.");
          return;
        }
        const addNew = Number(extraNew.trim() || "0");
        const addRev = Number(extraReviews.trim() || "0");
        if (
          !Number.isInteger(addNew) ||
          addNew < 0 ||
          !Number.isInteger(addRev) ||
          addRev < 0 ||
          (addNew === 0 && addRev === 0)
        ) {
          setError("Enter a positive whole number of extra New or Review Cards.");
          return;
        }
        await onIncreaseTodayLimits({
          deckId: activeDeck.id,
          newPerDay: effectiveLimits.newPerDay + addNew,
          reviewsPerDay: effectiveLimits.reviewsPerDay + addRev,
        });
        onClose();
        return;
      }

      if (!filteredDeckSpec) {
        return;
      }
      const rebuildId =
        targetExistingId && targetExistingId !== "__new__" ? targetExistingId : undefined;
      const resolvedName = customName.trim() || filteredDeckSpec.defaultName;
      await onCreateOrRebuildFilteredDeck({
        rebuildFilteredDeckId: rebuildId,
        name: resolvedName,
        filters: filteredDeckSpec.filters,
        reschedule: filteredDeckSpec.reschedule,
        cramDelays: filteredDeckSpec.cramDelays,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start Custom Study.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="custom-study-dialog-heading"
      data-testid="custom-study-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
    >
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-xl sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="custom-study-dialog-heading" className="text-lg font-semibold tracking-tight">
              Custom Study
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Extend today&apos;s limits or launch a focused Filtered Deck session without changing
              any Card&apos;s Home Deck.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close Custom Study"
            disabled={submitting}
            onClick={onClose}
            className="inline-flex h-10 w-10 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          {/* Deck scope selector */}
          <div className="space-y-1">
            <label htmlFor="custom-study-deck-select" className="block text-xs font-medium">
              Target Deck
            </label>
            <select
              id="custom-study-deck-select"
              disabled={submitting}
              value={preset === "increase_today_limits" ? (activeDeck?.id ?? "") : selectedDeckId}
              onChange={(e) => setSelectedDeckId(e.target.value)}
              data-testid="custom-study-deck-select"
              className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            >
              {preset !== "increase_today_limits" ? (
                <option value="">Entire Collection</option>
              ) : null}
              {decks.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.path}
                </option>
              ))}
            </select>
          </div>

          {/* 5 Preset Radio Cards */}
          <fieldset className="space-y-2 border-0 p-0">
            <legend className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Choose a preset
            </legend>
            <div className="space-y-1.5">
              {PRESET_OPTIONS.map((opt) => (
                <label
                  key={opt.kind}
                  data-testid={`custom-study-preset-${opt.kind}`}
                  className={cn(
                    "flex cursor-pointer items-start gap-2.5 rounded-xl border px-3 py-2.5 text-sm transition-colors",
                    preset === opt.kind
                      ? "border-primary bg-primary/5"
                      : "border-border bg-background/40 hover:bg-accent/40",
                  )}
                >
                  <input
                    type="radio"
                    name="custom-study-preset"
                    checked={preset === opt.kind}
                    onChange={() => {
                      setPreset(opt.kind);
                      setRescheduleOverride(null);
                      setError(null);
                    }}
                    className="mt-1"
                  />
                  <span>
                    <span className="block font-medium text-foreground">{opt.title}</span>
                    <span className="block text-xs text-muted-foreground">{opt.description}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          {/* Preset-specific configuration panel */}
          <div className="space-y-3 rounded-xl border border-border bg-background/60 p-4">
            {preset === "increase_today_limits" ? (
              <div className="space-y-3">
                <p className="text-xs text-muted-foreground">
                  Current effective limits for{" "}
                  <span className="font-semibold text-foreground">
                    {activeDeck?.path ?? "Deck"}
                  </span>{" "}
                  on <span className="font-mono">{currentStudyDay}</span>:{" "}
                  <span className="font-mono font-semibold text-foreground">
                    {effectiveLimits.newPerDay} new
                  </span>{" "}
                  ·{" "}
                  <span className="font-mono font-semibold text-foreground">
                    {effectiveLimits.reviewsPerDay} reviews
                  </span>
                  .
                </p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label htmlFor="custom-study-extra-new" className="block text-xs font-medium">
                      Increase today&apos;s New cards by
                    </label>
                    <input
                      id="custom-study-extra-new"
                      type="number"
                      min={0}
                      step={1}
                      value={extraNew}
                      onChange={(e) => setExtraNew(e.target.value)}
                      data-testid="custom-study-extra-new"
                      className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="custom-study-extra-reviews"
                      className="block text-xs font-medium"
                    >
                      Increase today&apos;s Reviews by
                    </label>
                    <input
                      id="custom-study-extra-reviews"
                      type="number"
                      min={0}
                      step={1}
                      value={extraReviews}
                      onChange={(e) => setExtraReviews(e.target.value)}
                      data-testid="custom-study-extra-reviews"
                      className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                    />
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {preset === "review_forgotten" || preset === "review_ahead" ? (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label htmlFor="custom-study-days" className="block text-xs font-medium">
                        {preset === "review_forgotten"
                          ? "Forgotten within last (days)"
                          : "Review ahead by (days)"}
                      </label>
                      <input
                        id="custom-study-days"
                        type="number"
                        min={1}
                        max={365}
                        step={1}
                        value={daysInput}
                        onChange={(e) => setDaysInput(e.target.value)}
                        data-testid="custom-study-days"
                        className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="custom-study-limit" className="block text-xs font-medium">
                        Max Cards
                      </label>
                      <input
                        id="custom-study-limit"
                        type="number"
                        min={1}
                        max={9999}
                        step={1}
                        value={limitInput}
                        onChange={(e) => setLimitInput(e.target.value)}
                        data-testid="custom-study-limit"
                        className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                      />
                    </div>
                  </div>
                ) : null}

                {preset === "preview_new" ? (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label
                        htmlFor="custom-study-added-days"
                        className="block text-xs font-medium"
                      >
                        Added within last (days, optional)
                      </label>
                      <input
                        id="custom-study-added-days"
                        type="number"
                        min={1}
                        max={365}
                        step={1}
                        placeholder="All new Cards"
                        value={previewAddedDays}
                        onChange={(e) => setPreviewAddedDays(e.target.value)}
                        data-testid="custom-study-added-days"
                        className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="custom-study-limit" className="block text-xs font-medium">
                        Max Cards
                      </label>
                      <input
                        id="custom-study-limit"
                        type="number"
                        min={1}
                        max={9999}
                        step={1}
                        value={limitInput}
                        onChange={(e) => setLimitInput(e.target.value)}
                        data-testid="custom-study-limit"
                        className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                      />
                    </div>
                  </div>
                ) : null}

                {preset === "study_by_state_or_tag" ? (
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <label
                          htmlFor="custom-study-card-state"
                          className="block text-xs font-medium"
                        >
                          Card state
                        </label>
                        <select
                          id="custom-study-card-state"
                          value={cardState}
                          onChange={(e) =>
                            setCardState(e.target.value as CustomStudyCardStateFilter)
                          }
                          data-testid="custom-study-card-state"
                          className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                        >
                          <option value="due">Due cards only</option>
                          <option value="new">New cards only</option>
                          <option value="review">Review cards</option>
                          <option value="learn">Learning cards</option>
                          <option value="all">All active cards (Cram)</option>
                        </select>
                      </div>
                      <div className="space-y-1">
                        <label htmlFor="custom-study-limit" className="block text-xs font-medium">
                          Max Cards
                        </label>
                        <input
                          id="custom-study-limit"
                          type="number"
                          min={1}
                          max={9999}
                          step={1}
                          value={limitInput}
                          onChange={(e) => setLimitInput(e.target.value)}
                          data-testid="custom-study-limit"
                          className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                        />
                      </div>
                    </div>

                    {existingTags.length > 0 ? (
                      <div className="space-y-1.5">
                        <p className="text-xs font-medium">Filter by Tags (optional)</p>
                        <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto rounded-lg border border-border bg-background p-2">
                          {existingTags.map((tag) => {
                            const inc = includeTags.includes(tag);
                            const exc = excludeTags.includes(tag);
                            return (
                              <div
                                key={tag}
                                className="inline-flex items-center gap-1 rounded-full border border-border bg-card px-2 py-0.5 text-xs"
                              >
                                <button
                                  type="button"
                                  data-testid={`custom-study-tag-include-${tag}`}
                                  onClick={() => toggleTagSelection(tag, "include")}
                                  className={cn(
                                    "rounded px-1 font-medium",
                                    inc ? "bg-primary text-primary-foreground" : "text-foreground",
                                  )}
                                >
                                  +{tag}
                                </button>
                                <button
                                  type="button"
                                  aria-label={`Exclude tag ${tag}`}
                                  data-testid={`custom-study-tag-exclude-${tag}`}
                                  onClick={() => toggleTagSelection(tag, "exclude")}
                                  className={cn(
                                    "rounded px-1 font-mono",
                                    exc
                                      ? "bg-destructive text-destructive-foreground"
                                      : "text-muted-foreground hover:text-destructive",
                                  )}
                                >
                                  -
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ) : null}

                    <label className="flex items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={filteredDeckSpec?.reschedule ?? false}
                        onChange={(e) => setRescheduleOverride(e.target.checked)}
                        data-testid="custom-study-reschedule-toggle"
                      />
                      <span>
                        Reschedule Cards based on my answers (uncheck for Cram / Preview mode)
                      </span>
                    </label>
                  </div>
                ) : null}

                {/* Rebuild existing Filtered Deck vs Create new */}
                {existingFilteredDecks.length > 0 ? (
                  <div className="space-y-1">
                    <label htmlFor="custom-study-target-fd" className="block text-xs font-medium">
                      Filtered Deck destination
                    </label>
                    <select
                      id="custom-study-target-fd"
                      value={targetExistingId}
                      onChange={(e) => setTargetExistingId(e.target.value)}
                      data-testid="custom-study-target-filtered-deck"
                      className="min-h-10 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm"
                    >
                      <option value="__new__">
                        Create new Filtered Deck ({filteredDeckSpec?.defaultName})
                      </option>
                      {existingFilteredDecks.map((fd) => (
                        <option key={fd.id} value={fd.id}>
                          Rebuild existing: {fd.name}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <label htmlFor="custom-study-fd-name" className="block text-xs font-medium">
                      Filtered Deck name
                    </label>
                    <input
                      id="custom-study-fd-name"
                      type="text"
                      value={customName}
                      placeholder={filteredDeckSpec?.defaultName ?? "Custom Study"}
                      onChange={(e) => setCustomName(e.target.value)}
                      data-testid="custom-study-fd-name"
                      className="min-h-10 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm"
                    />
                  </div>
                )}

                {/* Generated query & live count preview */}
                {filteredDeckSpec ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-secondary/40 px-3 py-2 text-xs">
                    <span className="truncate font-mono text-muted-foreground">
                      {filteredDeckSpec.filters[0]?.search || "(all active Cards)"} ·{" "}
                      <strong>{filteredDeckSpec.reschedule ? "Reschedule" : "Cram"}</strong>
                    </span>
                    {onPreview ? (
                      <span
                        data-testid="custom-study-preview-count"
                        className="font-mono font-semibold text-foreground"
                      >
                        {previewLoading
                          ? "Checking..."
                          : preview?.valid
                            ? `${preview.totalSelectedCount} ${preview.totalSelectedCount === 1 ? "Card" : "Cards"}`
                            : "—"}
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )}
          </div>

          {error ? (
            <div
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              {error}
            </div>
          ) : null}

          <div className="flex justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={onClose}
              className="min-h-11"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={submitting}
              data-testid="custom-study-submit"
              className="min-h-11"
            >
              {submitting
                ? "Starting..."
                : preset === "increase_today_limits"
                  ? "Update Limits & Study"
                  : targetExistingId && targetExistingId !== "__new__"
                    ? "Rebuild & Study"
                    : "Build & Study"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
