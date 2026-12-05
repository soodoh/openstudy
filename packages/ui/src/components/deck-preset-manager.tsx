import {
  DEFAULT_DECK_PRESET_CONFIG,
  type DeckPreset,
  type DeckPresetConfig,
  FSRS_6_DEFAULT_WEIGHTS,
  type LeechAction,
  type NewCardMix,
  type NewSortOrder,
  type RescheduleMode,
  type ReviewSortOrder,
  validateDeckPresetConfig,
} from "@openstudy/domain";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import {
  didSchedulingParametersChange,
  formatFsrsWeightsInput,
  formatStepsMinutesInput,
  getRecommendedRescheduleMode,
  parseFsrsWeightsInput,
  parseStepsMinutesInput,
} from "../lib/deck-preset-helpers";
import { cn } from "../lib/utils";
import { Button } from "./button";
import { DeckPresetEasyDaysEditor } from "./deck-preset-easy-days-editor";
import {
  DeckPresetRescheduleDialog,
  type DeckPresetReschedulePreviewSummary,
} from "./deck-preset-reschedule-dialog";
import { PlusIcon, TrashIcon, XIcon } from "./icons";

export interface DeckPresetAssignedDeck {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly presetId: string;
}

export interface DeckPresetManagerProps {
  readonly presets: readonly DeckPreset[];
  readonly decks: readonly DeckPresetAssignedDeck[];
  readonly busy?: boolean;
  readonly onCreatePreset: (input: {
    readonly name: string;
    readonly config: DeckPresetConfig;
  }) => Promise<{ readonly presetId: string }>;
  readonly onUpdatePreset: (input: {
    readonly presetId: string;
    readonly name: string;
    readonly config: DeckPresetConfig;
  }) => Promise<void>;
  readonly onDeletePreset: (input: { readonly presetId: string }) => Promise<void>;
  readonly onPreviewReschedule: (input: {
    readonly presetId: string;
    readonly mode: RescheduleMode;
  }) => Promise<DeckPresetReschedulePreviewSummary>;
  readonly onApplyReschedule: (input: {
    readonly presetId: string;
    readonly mode: RescheduleMode;
  }) => Promise<{ readonly affectedCount: number }>;
}

const REVIEW_SORT_OPTIONS: readonly { readonly value: ReviewSortOrder; readonly label: string }[] =
  [
    { value: "due_then_random", label: "Due date, then random" },
    {
      value: "due_then_ascending_retrievability",
      label: "Due date, then ascending Retrievability",
    },
    {
      value: "due_then_descending_retrievability",
      label: "Due date, then descending Retrievability",
    },
    { value: "ascending_intervals", label: "Ascending intervals (shortest first)" },
    { value: "descending_intervals", label: "Descending intervals (longest first)" },
    { value: "random", label: "Random" },
  ];

const NEW_CARD_MIX_OPTIONS: readonly { readonly value: NewCardMix; readonly label: string }[] = [
  { value: "after_reviews", label: "Show after reviews" },
  { value: "before_reviews", label: "Show before reviews" },
  { value: "mix", label: "Mix with reviews" },
];

const NEW_SORT_OPTIONS: readonly { readonly value: NewSortOrder; readonly label: string }[] = [
  { value: "sequential", label: "Sequential (insertion order)" },
  { value: "random", label: "Random" },
];

const LEECH_ACTION_OPTIONS: readonly { readonly value: LeechAction; readonly label: string }[] = [
  { value: "suspend", label: "Suspend Card & add leech Tag" },
  { value: "tag_only", label: "Add leech Tag only" },
];

export function DeckPresetManager({
  presets,
  decks,
  busy = false,
  onCreatePreset,
  onUpdatePreset,
  onDeletePreset,
  onPreviewReschedule,
  onApplyReschedule,
}: DeckPresetManagerProps) {
  const initialPreset = presets[0] ?? null;
  const [selectedPresetId, setSelectedPresetId] = useState<string>(() => initialPreset?.id ?? "");
  const [nameInput, setNameInput] = useState(() => initialPreset?.name ?? "");
  const [config, setConfig] = useState<DeckPresetConfig>(
    () => initialPreset?.config ?? DEFAULT_DECK_PRESET_CONFIG,
  );
  const [fsrsWeightsText, setFsrsWeightsText] = useState(() =>
    formatFsrsWeightsInput((initialPreset?.config ?? DEFAULT_DECK_PRESET_CONFIG).fsrsWeights),
  );
  const [learningStepsText, setLearningStepsText] = useState(() =>
    formatStepsMinutesInput(
      (initialPreset?.config ?? DEFAULT_DECK_PRESET_CONFIG).learningStepsMinutes,
    ),
  );
  const [relearningStepsText, setRelearningStepsText] = useState(() =>
    formatStepsMinutesInput(
      (initialPreset?.config ?? DEFAULT_DECK_PRESET_CONFIG).relearningStepsMinutes,
    ),
  );

  const [submitting, setSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [offerRescheduleMode, setOfferRescheduleMode] = useState<RescheduleMode | null>(null);

  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [newPresetName, setNewPresetName] = useState("");
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [rescheduleDialogOpen, setRescheduleDialogOpen] = useState(false);
  const [rescheduleDefaultMode, setRescheduleDefaultMode] =
    useState<RescheduleMode>("memory_state");

  const selectedPreset = useMemo(
    () => presets.find((p) => p.id === selectedPresetId) ?? presets[0] ?? null,
    [presets, selectedPresetId],
  );

  const deckCountByPresetId = useMemo(() => {
    const counts = new Map<string, number>();
    for (const deck of decks) {
      counts.set(deck.presetId, (counts.get(deck.presetId) ?? 0) + 1);
    }
    return counts;
  }, [decks]);

  const defaultPreset = useMemo(
    () => presets.find((p) => p.isDefault) ?? presets[0] ?? null,
    [presets],
  );

  // Synchronize form state whenever selectedPreset changes
  useEffect(() => {
    if (!selectedPreset) {
      return;
    }
    if (selectedPreset.id !== selectedPresetId) {
      setSelectedPresetId(selectedPreset.id);
    }
    setNameInput(selectedPreset.name);
    setConfig(selectedPreset.config);
    setFsrsWeightsText(formatFsrsWeightsInput(selectedPreset.config.fsrsWeights));
    setLearningStepsText(formatStepsMinutesInput(selectedPreset.config.learningStepsMinutes));
    setRelearningStepsText(formatStepsMinutesInput(selectedPreset.config.relearningStepsMinutes));
    setErrorMessage(null);
  }, [selectedPreset, selectedPresetId]);

  const hasUnsavedChanges = useMemo(() => {
    if (!selectedPreset) {
      return false;
    }
    if (nameInput.trim() !== selectedPreset.name) {
      return true;
    }
    const parsedWeights = parseFsrsWeightsInput(fsrsWeightsText);
    const parsedLearning = parseStepsMinutesInput(learningStepsText);
    const parsedRelearning = parseStepsMinutesInput(relearningStepsText);
    const effectiveConfig: DeckPresetConfig = {
      ...config,
      fsrsWeights: parsedWeights.ok ? parsedWeights.weights : config.fsrsWeights,
      learningStepsMinutes: parsedLearning.ok ? parsedLearning.steps : config.learningStepsMinutes,
      relearningStepsMinutes: parsedRelearning.ok
        ? parsedRelearning.steps
        : config.relearningStepsMinutes,
    };
    return JSON.stringify(effectiveConfig) !== JSON.stringify(selectedPreset.config);
  }, [selectedPreset, nameInput, config, fsrsWeightsText, learningStepsText, relearningStepsText]);

  const assignedDeckCount = selectedPreset ? (deckCountByPresetId.get(selectedPreset.id) ?? 0) : 0;

  function buildValidatedConfig():
    | { readonly ok: true; readonly config: DeckPresetConfig }
    | { readonly ok: false; readonly error: string } {
    const weightsCheck = parseFsrsWeightsInput(fsrsWeightsText);
    if (!weightsCheck.ok) {
      return { ok: false, error: weightsCheck.error };
    }
    const learningCheck = parseStepsMinutesInput(learningStepsText);
    if (!learningCheck.ok) {
      return { ok: false, error: `Learning steps: ${learningCheck.error}` };
    }
    const relearningCheck = parseStepsMinutesInput(relearningStepsText);
    if (!relearningCheck.ok) {
      return { ok: false, error: `Relearning steps: ${relearningCheck.error}` };
    }

    const candidate: DeckPresetConfig = {
      ...config,
      fsrsWeights: weightsCheck.weights,
      learningStepsMinutes: learningCheck.steps,
      relearningStepsMinutes: relearningCheck.steps,
    };
    const domainCheck = validateDeckPresetConfig(candidate);
    if (!domainCheck.ok) {
      const firstIssue = domainCheck.issues[0];
      return {
        ok: false,
        error: firstIssue ? `${firstIssue.path}: ${firstIssue.message}` : "Invalid Deck Preset.",
      };
    }
    return { ok: true, config: candidate };
  }

  async function handleSavePreset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedPreset) {
      return;
    }
    setErrorMessage(null);
    setStatusMessage(null);

    const trimmedName = nameInput.trim();
    if (trimmedName.length === 0) {
      setErrorMessage("Preset name is required.");
      return;
    }

    const checked = buildValidatedConfig();
    if (!checked.ok) {
      setErrorMessage(checked.error);
      return;
    }

    const schedulingChanged = didSchedulingParametersChange(selectedPreset.config, checked.config);
    const recommendedMode = getRecommendedRescheduleMode(selectedPreset.config, checked.config);

    setSubmitting(true);
    try {
      await onUpdatePreset({
        presetId: selectedPreset.id,
        name: trimmedName,
        config: checked.config,
      });
      setStatusMessage(
        `Saved Deck Preset "${trimmedName}". Existing Cards were not automatically rescheduled.`,
      );
      setOfferRescheduleMode(schedulingChanged ? recommendedMode : null);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not save Deck Preset.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCreateNewPreset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = newPresetName.trim();
    if (!trimmed) {
      setErrorMessage("Preset name is required.");
      return;
    }
    setSubmitting(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const created = await onCreatePreset({
        name: trimmed,
        config: DEFAULT_DECK_PRESET_CONFIG,
      });
      setCreateModalOpen(false);
      setNewPresetName("");
      setSelectedPresetId(created.presetId);
      setOfferRescheduleMode(null);
      setStatusMessage(`Created Deck Preset "${trimmed}".`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not create Deck Preset.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleClonePreset() {
    if (!selectedPreset) {
      return;
    }
    const checked = buildValidatedConfig();
    const cloneConfig = checked.ok ? checked.config : selectedPreset.config;
    const cloneName = `${selectedPreset.name} (Copy)`;

    setSubmitting(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const created = await onCreatePreset({
        name: cloneName,
        config: cloneConfig,
      });
      setSelectedPresetId(created.presetId);
      setOfferRescheduleMode(null);
      setStatusMessage(`Cloned Deck Preset as "${cloneName}".`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not clone Deck Preset.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmDelete() {
    if (!selectedPreset || selectedPreset.isDefault) {
      return;
    }
    setSubmitting(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const deletedName = selectedPreset.name;
      const reassignedCount = assignedDeckCount;
      await onDeletePreset({ presetId: selectedPreset.id });
      setDeleteModalOpen(false);
      setOfferRescheduleMode(null);
      if (defaultPreset) {
        setSelectedPresetId(defaultPreset.id);
      }
      setStatusMessage(
        reassignedCount > 0
          ? `Deleted Deck Preset "${deletedName}" and reassigned ${reassignedCount} ${reassignedCount === 1 ? "Deck" : "Decks"} to ${defaultPreset?.name ?? "Default"}.`
          : `Deleted Deck Preset "${deletedName}".`,
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not delete Deck Preset.");
    } finally {
      setSubmitting(false);
    }
  }

  const parsedWeightCount = useMemo(() => {
    const tokens = fsrsWeightsText
      .trim()
      .split(/[\s,]+/)
      .filter((t) => t.length > 0);
    return tokens.length;
  }, [fsrsWeightsText]);

  const isDisabled = busy || submitting;

  return (
    <section aria-labelledby="deck-presets-heading" className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1
            id="deck-presets-heading"
            className="text-2xl font-semibold tracking-tight sm:text-3xl"
          >
            Deck Presets
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Manage reusable FSRS-6 parameters, learning steps, daily limits, sort orders, and 7-day
            Easy Days weights across your Collection.
          </p>
        </div>

        <Button
          type="button"
          className="min-h-11"
          disabled={isDisabled}
          onClick={() => {
            setNewPresetName("");
            setCreateModalOpen(true);
          }}
        >
          <PlusIcon className="h-4 w-4" />
          <span>New Preset</span>
        </Button>
      </div>

      {statusMessage ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="deck-presets-status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 text-sm text-card-foreground"
        >
          <span>{statusMessage}</span>
          <div className="flex items-center gap-2">
            {offerRescheduleMode && selectedPreset ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setRescheduleDefaultMode(offerRescheduleMode);
                  setRescheduleDialogOpen(true);
                }}
              >
                Reschedule cards...
              </Button>
            ) : null}
            <button
              type="button"
              onClick={() => setStatusMessage(null)}
              className="rounded-md px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground"
            >
              Dismiss
            </button>
          </div>
        </div>
      ) : null}

      {errorMessage ? (
        <div
          role="alert"
          data-testid="deck-presets-error"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {errorMessage}
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[260px_minmax(0,1fr)]">
        {/* Preset selector sidebar */}
        <aside aria-label="Deck Presets list" className="space-y-2">
          <div className="rounded-xl border border-border bg-card p-2 shadow-xs">
            <ul className="space-y-1">
              {presets.map((preset) => {
                const count = deckCountByPresetId.get(preset.id) ?? 0;
                const isSelected = selectedPreset?.id === preset.id;
                return (
                  <li key={preset.id}>
                    <button
                      type="button"
                      data-testid={`preset-item-${preset.id}`}
                      aria-current={isSelected ? "true" : undefined}
                      onClick={() => {
                        setSelectedPresetId(preset.id);
                        setOfferRescheduleMode(null);
                      }}
                      className={cn(
                        "flex min-h-11 w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        isSelected
                          ? "bg-primary/10 font-semibold text-primary"
                          : "text-card-foreground hover:bg-accent hover:text-accent-foreground",
                      )}
                    >
                      <span className="min-w-0 truncate">{preset.name}</span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        {preset.isDefault ? (
                          <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-secondary-foreground">
                            Default
                          </span>
                        ) : null}
                        <span className="font-mono text-xs text-muted-foreground">
                          {count} {count === 1 ? "Deck" : "Decks"}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </aside>

        {/* Preset editor form */}
        {selectedPreset ? (
          <form
            onSubmit={handleSavePreset}
            className="space-y-6 rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xs sm:p-6"
          >
            {/* Header & actions */}
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
              <div className="min-w-[200px] flex-1 space-y-1.5">
                <label
                  htmlFor="preset-name-input"
                  className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground"
                >
                  Preset name
                </label>
                <input
                  id="preset-name-input"
                  type="text"
                  required
                  disabled={isDisabled}
                  value={nameInput}
                  onChange={(event) => setNameInput(event.target.value)}
                  className="w-full max-w-md min-h-11 rounded-md border border-input bg-background px-3 py-2 text-base font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
                <p className="text-xs text-muted-foreground">
                  Assigned to {assignedDeckCount} {assignedDeckCount === 1 ? "Deck" : "Decks"}.
                  {selectedPreset.isDefault
                    ? " The Collection's Default Deck Preset cannot be deleted."
                    : ""}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-10"
                  disabled={isDisabled}
                  onClick={() => void handleClonePreset()}
                >
                  Clone
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-10"
                  disabled={isDisabled}
                  onClick={() => {
                    setRescheduleDefaultMode(offerRescheduleMode ?? "memory_state");
                    setRescheduleDialogOpen(true);
                  }}
                >
                  Reschedule cards
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-10 text-destructive hover:bg-destructive/10 hover:text-destructive"
                  disabled={isDisabled || selectedPreset.isDefault}
                  title={
                    selectedPreset.isDefault
                      ? "Cannot delete the Default Deck Preset"
                      : "Delete Deck Preset"
                  }
                  onClick={() => setDeleteModalOpen(true)}
                >
                  <TrashIcon className="h-4 w-4" />
                  <span>Delete</span>
                </Button>
              </div>
            </div>

            {/* Section 1: Daily Limits */}
            <fieldset className="space-y-4">
              <legend className="text-base font-semibold text-foreground">Daily Limits</legend>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label
                    htmlFor="preset-new-per-day"
                    className="block text-sm font-medium text-foreground"
                  >
                    New cards / day
                  </label>
                  <input
                    id="preset-new-per-day"
                    type="number"
                    min={0}
                    step={1}
                    required
                    disabled={isDisabled}
                    value={config.newPerDay}
                    onChange={(event) =>
                      setConfig((prev) => ({
                        ...prev,
                        newPerDay: Math.max(0, Number.parseInt(event.target.value || "0", 10) || 0),
                      }))
                    }
                    className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="preset-reviews-per-day"
                    className="block text-sm font-medium text-foreground"
                  >
                    Reviews / day
                  </label>
                  <input
                    id="preset-reviews-per-day"
                    type="number"
                    min={0}
                    step={1}
                    required
                    disabled={isDisabled}
                    value={config.reviewsPerDay}
                    onChange={(event) =>
                      setConfig((prev) => ({
                        ...prev,
                        reviewsPerDay: Math.max(
                          0,
                          Number.parseInt(event.target.value || "0", 10) || 0,
                        ),
                      }))
                    }
                    className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </div>
              </div>

              <label className="flex items-start gap-2.5 text-sm">
                <input
                  id="preset-new-ignore-review-limit"
                  type="checkbox"
                  disabled={isDisabled}
                  checked={config.newCardsIgnoreReviewLimit}
                  onChange={(event) =>
                    setConfig((prev) => ({
                      ...prev,
                      newCardsIgnoreReviewLimit: event.target.checked,
                    }))
                  }
                  className="mt-0.5 h-4 w-4 rounded border-input accent-primary"
                />
                <span>
                  <span className="block font-medium text-foreground">
                    New cards ignore review limit
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    Allow introducing New Cards even after today&apos;s review limit is reached.
                  </span>
                </span>
              </label>
            </fieldset>

            {/* Section 2: FSRS-6 */}
            <fieldset className="space-y-4 border-t border-border pt-5">
              <legend className="text-base font-semibold text-foreground">FSRS-6 Scheduling</legend>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label
                    htmlFor="preset-desired-retention"
                    className="block text-sm font-medium text-foreground"
                  >
                    Desired retention (0.70–0.99)
                  </label>
                  <input
                    id="preset-desired-retention"
                    type="number"
                    min={0.7}
                    max={0.99}
                    step={0.01}
                    required
                    disabled={isDisabled}
                    value={config.desiredRetention}
                    onChange={(event) =>
                      setConfig((prev) => ({
                        ...prev,
                        desiredRetention: Number(event.target.value),
                      }))
                    }
                    className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="preset-max-interval"
                    className="block text-sm font-medium text-foreground"
                  >
                    Maximum interval (days)
                  </label>
                  <input
                    id="preset-max-interval"
                    type="number"
                    min={1}
                    max={36500}
                    step={1}
                    required
                    disabled={isDisabled}
                    value={config.maximumInterval}
                    onChange={(event) =>
                      setConfig((prev) => ({
                        ...prev,
                        maximumInterval: Math.max(
                          1,
                          Number.parseInt(event.target.value || "1", 10) || 1,
                        ),
                      }))
                    }
                    className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </div>
              </div>

              <label className="flex items-start gap-2.5 text-sm">
                <input
                  id="preset-enable-short-term"
                  type="checkbox"
                  disabled={isDisabled}
                  checked={config.enableShortTerm}
                  onChange={(event) =>
                    setConfig((prev) => ({ ...prev, enableShortTerm: event.target.checked }))
                  }
                  className="mt-0.5 h-4 w-4 rounded border-input accent-primary"
                />
                <span>
                  <span className="block font-medium text-foreground">
                    Enable FSRS-6 short-term scheduling
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    Applies same-day stability modeling and intraday FSRS scheduling when learning
                    steps are blank.
                  </span>
                </span>
              </label>

              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="preset-fsrs-weights"
                    className="block text-sm font-medium text-foreground"
                  >
                    FSRS weights ({parsedWeightCount} parameters — supports 17, 19, or 21)
                  </label>
                  <button
                    type="button"
                    disabled={isDisabled}
                    onClick={() => {
                      setFsrsWeightsText(formatFsrsWeightsInput(FSRS_6_DEFAULT_WEIGHTS));
                      setConfig((prev) => ({ ...prev, fsrsWeights: [...FSRS_6_DEFAULT_WEIGHTS] }));
                    }}
                    className="text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    Reset to FSRS-6 defaults
                  </button>
                </div>
                <textarea
                  id="preset-fsrs-weights"
                  rows={3}
                  disabled={isDisabled}
                  value={fsrsWeightsText}
                  onChange={(event) => setFsrsWeightsText(event.target.value)}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </div>
            </fieldset>

            {/* Section 3: Learning & Relearning Steps */}
            <fieldset className="space-y-4 border-t border-border pt-5">
              <legend className="text-base font-semibold text-foreground">
                Learning &amp; Relearning Steps
              </legend>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <label
                    htmlFor="preset-learning-steps"
                    className="block text-sm font-medium text-foreground"
                  >
                    Learning steps (minutes)
                  </label>
                  <input
                    id="preset-learning-steps"
                    type="text"
                    disabled={isDisabled}
                    placeholder="e.g. 1, 10 (blank = FSRS)"
                    value={learningStepsText}
                    onChange={(event) => setLearningStepsText(event.target.value)}
                    className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="preset-relearning-steps"
                    className="block text-sm font-medium text-foreground"
                  >
                    Relearning steps (minutes)
                  </label>
                  <input
                    id="preset-relearning-steps"
                    type="text"
                    disabled={isDisabled}
                    placeholder="e.g. 10 (blank = FSRS)"
                    value={relearningStepsText}
                    onChange={(event) => setRelearningStepsText(event.target.value)}
                    className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="preset-learn-ahead"
                    className="block text-sm font-medium text-foreground"
                  >
                    Learn-ahead window (minutes)
                  </label>
                  <input
                    id="preset-learn-ahead"
                    type="number"
                    min={0}
                    step={1}
                    required
                    disabled={isDisabled}
                    value={config.learnAheadMinutes}
                    onChange={(event) =>
                      setConfig((prev) => ({
                        ...prev,
                        learnAheadMinutes: Math.max(0, Number(event.target.value) || 0),
                      }))
                    }
                    className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </div>
              </div>
            </fieldset>

            {/* Section 4: Display Sort Orders */}
            <fieldset className="space-y-4 border-t border-border pt-5">
              <legend className="text-base font-semibold text-foreground">
                Display &amp; Queue Order
              </legend>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <label
                    htmlFor="preset-new-card-mix"
                    className="block text-sm font-medium text-foreground"
                  >
                    New / review order
                  </label>
                  <select
                    id="preset-new-card-mix"
                    disabled={isDisabled}
                    value={config.newCardMix}
                    onChange={(event) =>
                      setConfig((prev) => ({
                        ...prev,
                        newCardMix: event.target.value as NewCardMix,
                      }))
                    }
                    className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {NEW_CARD_MIX_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="preset-new-sort-order"
                    className="block text-sm font-medium text-foreground"
                  >
                    New card sort order
                  </label>
                  <select
                    id="preset-new-sort-order"
                    disabled={isDisabled}
                    value={config.newSortOrder}
                    onChange={(event) =>
                      setConfig((prev) => ({
                        ...prev,
                        newSortOrder: event.target.value as NewSortOrder,
                      }))
                    }
                    className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {NEW_SORT_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="preset-review-sort-order"
                    className="block text-sm font-medium text-foreground"
                  >
                    Review sort order
                  </label>
                  <select
                    id="preset-review-sort-order"
                    disabled={isDisabled}
                    value={config.reviewSortOrder}
                    onChange={(event) =>
                      setConfig((prev) => ({
                        ...prev,
                        reviewSortOrder: event.target.value as ReviewSortOrder,
                      }))
                    }
                    className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {REVIEW_SORT_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </fieldset>

            {/* Section 5: Sibling Burying, Leeches & Timer */}
            <fieldset className="space-y-4 border-t border-border pt-5">
              <legend className="text-base font-semibold text-foreground">
                Sibling Burying, Leeches &amp; Timer
              </legend>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="flex items-center gap-2.5 text-sm">
                  <input
                    id="preset-bury-new"
                    type="checkbox"
                    disabled={isDisabled}
                    checked={config.buryNewSiblings}
                    onChange={(event) =>
                      setConfig((prev) => ({ ...prev, buryNewSiblings: event.target.checked }))
                    }
                    className="h-4 w-4 rounded border-input accent-primary"
                  />
                  <span className="font-medium text-foreground">Bury New Siblings</span>
                </label>

                <label className="flex items-center gap-2.5 text-sm">
                  <input
                    id="preset-bury-review"
                    type="checkbox"
                    disabled={isDisabled}
                    checked={config.buryReviewSiblings}
                    onChange={(event) =>
                      setConfig((prev) => ({ ...prev, buryReviewSiblings: event.target.checked }))
                    }
                    className="h-4 w-4 rounded border-input accent-primary"
                  />
                  <span className="font-medium text-foreground">Bury Review Siblings</span>
                </label>

                <label className="flex items-center gap-2.5 text-sm">
                  <input
                    id="preset-bury-interday-learning"
                    type="checkbox"
                    disabled={isDisabled}
                    checked={config.buryInterdayLearningSiblings}
                    onChange={(event) =>
                      setConfig((prev) => ({
                        ...prev,
                        buryInterdayLearningSiblings: event.target.checked,
                      }))
                    }
                    className="h-4 w-4 rounded border-input accent-primary"
                  />
                  <span className="font-medium text-foreground">
                    Bury interday learning Siblings
                  </span>
                </label>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <label
                    htmlFor="preset-leech-threshold"
                    className="block text-sm font-medium text-foreground"
                  >
                    Leech threshold (0 disables)
                  </label>
                  <input
                    id="preset-leech-threshold"
                    type="number"
                    min={0}
                    step={1}
                    required
                    disabled={isDisabled}
                    value={config.leechThreshold}
                    onChange={(event) =>
                      setConfig((prev) => ({
                        ...prev,
                        leechThreshold: Math.max(
                          0,
                          Number.parseInt(event.target.value || "0", 10) || 0,
                        ),
                      }))
                    }
                    className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="preset-leech-action"
                    className="block text-sm font-medium text-foreground"
                  >
                    Leech action
                  </label>
                  <select
                    id="preset-leech-action"
                    disabled={isDisabled}
                    value={config.leechAction}
                    onChange={(event) =>
                      setConfig((prev) => ({
                        ...prev,
                        leechAction: event.target.value as LeechAction,
                      }))
                    }
                    className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {LEECH_ACTION_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="preset-max-answer-seconds"
                    className="block text-sm font-medium text-foreground"
                  >
                    Maximum answer timer (seconds)
                  </label>
                  <input
                    id="preset-max-answer-seconds"
                    type="number"
                    min={1}
                    max={3600}
                    step={1}
                    required
                    disabled={isDisabled}
                    value={config.maxAnswerSeconds}
                    onChange={(event) =>
                      setConfig((prev) => ({
                        ...prev,
                        maxAnswerSeconds: Math.max(
                          1,
                          Number.parseInt(event.target.value || "60", 10) || 60,
                        ),
                      }))
                    }
                    className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </div>
              </div>
            </fieldset>

            {/* Section 6: 7-Day Easy Days */}
            <fieldset className="space-y-3 border-t border-border pt-5">
              <div>
                <legend className="text-base font-semibold text-foreground">
                  Easy Days (Weekday Load Balancing)
                </legend>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Shift eligible review intervals (3+ days) within the FSRS fuzz window toward
                  lighter days of the week. Exam Deadlines always take priority over Easy Days.
                </p>
              </div>
              <DeckPresetEasyDaysEditor
                value={config.easyDays}
                disabled={isDisabled}
                onChange={(nextEasyDays) =>
                  setConfig((prev) => ({ ...prev, easyDays: nextEasyDays }))
                }
              />
            </fieldset>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
              <p className="text-xs text-muted-foreground">
                Saving updates future scheduling only and never silently reschedules existing Cards.
              </p>
              <Button type="submit" className="min-h-11" disabled={isDisabled}>
                {submitting ? "Saving..." : "Save Preset"}
              </Button>
            </div>
          </form>
        ) : null}
      </div>

      {/* Create Preset modal */}
      {createModalOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <button
            type="button"
            tabIndex={-1}
            aria-label="Close create preset dialog backdrop"
            onClick={() => {
              if (!submitting) setCreateModalOpen(false);
            }}
            className="fixed inset-0 bg-black/50"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-preset-title"
            className="relative z-10 w-full max-w-md rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 id="create-preset-title" className="text-lg font-semibold">
                Create Deck Preset
              </h2>
              <button
                type="button"
                aria-label="Close dialog"
                disabled={submitting}
                onClick={() => setCreateModalOpen(false)}
                className="inline-flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground"
              >
                <XIcon className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleCreateNewPreset} className="mt-4 space-y-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="new-preset-name"
                  className="block text-sm font-medium text-foreground"
                >
                  Preset name
                </label>
                <input
                  id="new-preset-name"
                  type="text"
                  required
                  placeholder="e.g. Exam Intensive"
                  value={newPresetName}
                  onChange={(event) => setNewPresetName(event.target.value)}
                  className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={submitting}
                  onClick={() => setCreateModalOpen(false)}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={submitting}>
                  Create Preset
                </Button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {/* Delete Preset confirmation modal */}
      {deleteModalOpen && selectedPreset && !selectedPreset.isDefault ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <button
            type="button"
            tabIndex={-1}
            aria-label="Close delete preset dialog backdrop"
            onClick={() => {
              if (!submitting) setDeleteModalOpen(false);
            }}
            className="fixed inset-0 bg-black/50"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-preset-title"
            className="relative z-10 w-full max-w-md rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl"
          >
            <h2 id="delete-preset-title" className="text-lg font-semibold">
              Delete Deck Preset
            </h2>
            <p className="mt-2 text-sm text-muted-foreground">
              Delete <span className="font-semibold text-foreground">{selectedPreset.name}</span>?
            </p>
            <p
              data-testid="delete-preset-reassignment-notice"
              className="mt-2 rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-sm text-foreground"
            >
              {assignedDeckCount === 0
                ? "No active Decks are currently assigned to this preset."
                : `${assignedDeckCount} ${assignedDeckCount === 1 ? "Deck" : "Decks"} will be reassigned to the ${defaultPreset?.name ?? "Default"} Deck Preset.`}
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={submitting}
                onClick={() => setDeleteModalOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={submitting}
                onClick={() => void handleConfirmDelete()}
              >
                Delete Preset
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Opt-in Reschedule Cards dialog */}
      {selectedPreset ? (
        <DeckPresetRescheduleDialog
          open={rescheduleDialogOpen}
          presetId={selectedPreset.id}
          presetName={selectedPreset.name}
          defaultMode={rescheduleDefaultMode}
          hasUnsavedChanges={hasUnsavedChanges}
          onClose={() => setRescheduleDialogOpen(false)}
          onPreview={onPreviewReschedule}
          onApply={async (input) => {
            const result = await onApplyReschedule(input);
            setOfferRescheduleMode(null);
            setStatusMessage(
              `Rescheduled ${result.affectedCount} ${result.affectedCount === 1 ? "Card" : "Cards"} under "${selectedPreset.name}" and logged rescheduled Reviews.`,
            );
            return result;
          }}
        />
      ) : null}
    </section>
  );
}
