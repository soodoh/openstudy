import {
  DEFAULT_DECK_PRESET_CONFIG,
  type DeckPreset,
  type DeckPresetConfig,
  type RescheduleMode,
  validateDeckPresetConfig,
} from "@openstudy/domain";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  didSchedulingParametersChange,
  formatFsrsWeightsInput,
  formatStepsMinutesInput,
  getRecommendedRescheduleMode,
  parseFsrsWeightsInput,
  parseStepsMinutesInput,
} from "../lib/deck-preset-helpers";
import { Button } from "./button";
import { CreateDeckPresetDialog, DeleteDeckPresetDialog } from "./deck-preset-dialogs";
import { DeckPresetFormSections } from "./deck-preset-form-sections";
import {
  DeckPresetRescheduleDialog,
  type DeckPresetReschedulePreviewSummary,
} from "./deck-preset-reschedule-dialog";
import { DeckPresetSidebar } from "./deck-preset-sidebar";
import { PlusIcon, TrashIcon } from "./icons";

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
  /** Omit both reschedule callbacks where bulk rescheduling is unavailable (offline). */
  readonly onPreviewReschedule?: (input: {
    readonly presetId: string;
    readonly mode: RescheduleMode;
  }) => Promise<DeckPresetReschedulePreviewSummary>;
  readonly onApplyReschedule?: (input: {
    readonly presetId: string;
    readonly mode: RescheduleMode;
  }) => Promise<{ readonly affectedCount: number }>;
}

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
  const [createDialogError, setCreateDialogError] = useState<string | null>(null);
  const [deleteTargetPresetId, setDeleteTargetPresetId] = useState<string | null>(null);
  const [deleteDialogError, setDeleteDialogError] = useState<string | null>(null);
  const [rescheduleTargetPresetId, setRescheduleTargetPresetId] = useState<string | null>(null);
  const [rescheduleDefaultMode, setRescheduleDefaultMode] =
    useState<RescheduleMode>("memory_state");
  const latestPresetsRef = useRef(presets);
  const lastRescheduleErrorRef = useRef<string | null>(null);

  useEffect(() => {
    latestPresetsRef.current = presets;
  }, [presets]);

  const selectedPreset = useMemo(
    () => presets.find((p) => p.id === selectedPresetId) ?? presets[0] ?? null,
    [presets, selectedPresetId],
  );

  const deleteTargetPreset = useMemo(
    () =>
      deleteTargetPresetId ? (presets.find((p) => p.id === deleteTargetPresetId) ?? null) : null,
    [presets, deleteTargetPresetId],
  );

  const rescheduleTargetPreset = useMemo(
    () =>
      rescheduleTargetPresetId
        ? (presets.find((p) => p.id === rescheduleTargetPresetId) ?? null)
        : null,
    [presets, rescheduleTargetPresetId],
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

  useEffect(() => {
    if (!submitting && deleteTargetPresetId && !deleteTargetPreset) {
      setDeleteTargetPresetId(null);
      setDeleteDialogError(null);
      setErrorMessage(
        deleteDialogError ?? "This Deck Preset is no longer available. Please try again.",
      );
    }
  }, [submitting, deleteTargetPresetId, deleteTargetPreset, deleteDialogError]);

  useEffect(() => {
    if (rescheduleTargetPresetId && !rescheduleTargetPreset) {
      const promotedError = lastRescheduleErrorRef.current;
      lastRescheduleErrorRef.current = null;
      setRescheduleTargetPresetId(null);
      setErrorMessage(
        promotedError ?? "This Deck Preset is no longer available. Please try again.",
      );
    }
  }, [rescheduleTargetPresetId, rescheduleTargetPreset]);

  const selectedPresetSyncKey = selectedPreset
    ? `${selectedPreset.id}:${selectedPreset.updatedAt}:${selectedPreset.name}:${JSON.stringify(selectedPreset.config)}`
    : "";
  const syncedPresetKeyRef = useRef<string>(selectedPresetSyncKey);

  // Synchronize form state only when the selected preset's identity or saved data changes,
  // so unrelated Collection refreshes keep unsaved form edits and error banners intact.
  useEffect(() => {
    if (!selectedPreset) {
      syncedPresetKeyRef.current = "";
      return;
    }
    if (selectedPreset.id !== selectedPresetId) {
      setSelectedPresetId(selectedPreset.id);
    }
    if (syncedPresetKeyRef.current === selectedPresetSyncKey) {
      return;
    }
    syncedPresetKeyRef.current = selectedPresetSyncKey;
    setNameInput(selectedPreset.name);
    setConfig(selectedPreset.config);
    setFsrsWeightsText(formatFsrsWeightsInput(selectedPreset.config.fsrsWeights));
    setLearningStepsText(formatStepsMinutesInput(selectedPreset.config.learningStepsMinutes));
    setRelearningStepsText(formatStepsMinutesInput(selectedPreset.config.relearningStepsMinutes));
  }, [selectedPreset, selectedPresetId, selectedPresetSyncKey]);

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
  const deleteAssignedDeckCount = deleteTargetPreset
    ? (deckCountByPresetId.get(deleteTargetPreset.id) ?? 0)
    : 0;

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
      setCreateDialogError("Preset name is required.");
      return;
    }
    setSubmitting(true);
    setCreateDialogError(null);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const created = await onCreatePreset({
        name: trimmed,
        config: DEFAULT_DECK_PRESET_CONFIG,
      });
      setCreateModalOpen(false);
      setNewPresetName("");
      setCreateDialogError(null);
      setSelectedPresetId(created.presetId);
      setOfferRescheduleMode(null);
      setStatusMessage(`Created Deck Preset "${trimmed}".`);
    } catch (err) {
      setCreateDialogError(err instanceof Error ? err.message : "Could not create Deck Preset.");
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
    if (!deleteTargetPreset || deleteTargetPreset.isDefault) {
      return;
    }
    const targetPresetId = deleteTargetPreset.id;
    const deletedName = deleteTargetPreset.name;
    const reassignedCount = deleteAssignedDeckCount;
    setSubmitting(true);
    setDeleteDialogError(null);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await onDeletePreset({ presetId: targetPresetId });
      setDeleteTargetPresetId(null);
      setDeleteDialogError(null);
      setOfferRescheduleMode(null);
      if (defaultPreset && selectedPreset?.id === targetPresetId) {
        setSelectedPresetId(defaultPreset.id);
      }
      setStatusMessage(
        reassignedCount > 0
          ? `Deleted Deck Preset "${deletedName}" and reassigned ${reassignedCount} ${reassignedCount === 1 ? "Deck" : "Decks"} to ${defaultPreset?.name ?? "Default"}.`
          : `Deleted Deck Preset "${deletedName}".`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not delete Deck Preset.";
      if (!latestPresetsRef.current.some((p) => p.id === targetPresetId)) {
        setDeleteTargetPresetId(null);
        setDeleteDialogError(null);
        setErrorMessage(message);
      } else {
        setDeleteDialogError(message);
      }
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
  const canReschedule = Boolean(onPreviewReschedule && onApplyReschedule);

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
            setCreateDialogError(null);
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
            {canReschedule && offerRescheduleMode && selectedPreset ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setRescheduleDefaultMode(offerRescheduleMode);
                  lastRescheduleErrorRef.current = null;
                  setRescheduleTargetPresetId(selectedPreset.id);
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
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive-text"
        >
          {errorMessage}
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[260px_minmax(0,1fr)]">
        <DeckPresetSidebar
          presets={presets}
          selectedPresetId={selectedPreset?.id ?? null}
          deckCountByPresetId={deckCountByPresetId}
          onSelectPreset={(presetId) => {
            setSelectedPresetId(presetId);
            setOfferRescheduleMode(null);
            setErrorMessage(null);
          }}
        />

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
                {canReschedule ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-10"
                    disabled={isDisabled}
                    onClick={() => {
                      setRescheduleDefaultMode(offerRescheduleMode ?? "memory_state");
                      lastRescheduleErrorRef.current = null;
                      setRescheduleTargetPresetId(selectedPreset.id);
                    }}
                  >
                    Reschedule cards
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-10 text-destructive-text hover:bg-destructive/10 hover:text-destructive-text"
                  disabled={isDisabled || selectedPreset.isDefault}
                  title={
                    selectedPreset.isDefault
                      ? "Cannot delete the Default Deck Preset"
                      : "Delete Deck Preset"
                  }
                  onClick={() => {
                    setDeleteDialogError(null);
                    setDeleteTargetPresetId(selectedPreset.id);
                  }}
                >
                  <TrashIcon className="h-4 w-4" />
                  <span>Delete</span>
                </Button>
              </div>
            </div>

            <DeckPresetFormSections
              config={config}
              setConfig={setConfig}
              fsrsWeightsText={fsrsWeightsText}
              onFsrsWeightsTextChange={setFsrsWeightsText}
              parsedWeightCount={parsedWeightCount}
              learningStepsText={learningStepsText}
              onLearningStepsTextChange={setLearningStepsText}
              relearningStepsText={relearningStepsText}
              onRelearningStepsTextChange={setRelearningStepsText}
              disabled={isDisabled}
            />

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

      <CreateDeckPresetDialog
        open={createModalOpen}
        name={newPresetName}
        submitting={submitting}
        errorMessage={createDialogError}
        onNameChange={setNewPresetName}
        onClose={() => {
          setCreateModalOpen(false);
          setCreateDialogError(null);
        }}
        onSubmit={handleCreateNewPreset}
      />

      <DeleteDeckPresetDialog
        open={deleteTargetPreset !== null}
        preset={deleteTargetPreset}
        defaultPresetName={defaultPreset?.name ?? "Default"}
        assignedDeckCount={deleteAssignedDeckCount}
        submitting={submitting}
        errorMessage={deleteDialogError}
        onClose={() => {
          setDeleteTargetPresetId(null);
          setDeleteDialogError(null);
        }}
        onConfirm={() => void handleConfirmDelete()}
      />

      {/* Opt-in Reschedule Cards dialog */}
      {rescheduleTargetPreset && onPreviewReschedule && onApplyReschedule ? (
        <DeckPresetRescheduleDialog
          open
          presetId={rescheduleTargetPreset.id}
          presetName={rescheduleTargetPreset.name}
          defaultMode={rescheduleDefaultMode}
          hasUnsavedChanges={selectedPreset?.id === rescheduleTargetPreset.id && hasUnsavedChanges}
          onClose={() => {
            lastRescheduleErrorRef.current = null;
            setRescheduleTargetPresetId(null);
          }}
          onPreview={onPreviewReschedule}
          onApply={async (input) => {
            try {
              const result = await onApplyReschedule(input);
              lastRescheduleErrorRef.current = null;
              setOfferRescheduleMode(null);
              setStatusMessage(
                `Rescheduled ${result.affectedCount} ${result.affectedCount === 1 ? "Card" : "Cards"} under "${rescheduleTargetPreset.name}" and logged rescheduled Reviews.`,
              );
              return result;
            } catch (err) {
              const message = err instanceof Error ? err.message : "Could not reschedule Cards.";
              if (!latestPresetsRef.current.some((p) => p.id === input.presetId)) {
                lastRescheduleErrorRef.current = null;
                setRescheduleTargetPresetId(null);
                setErrorMessage(message);
              } else {
                lastRescheduleErrorRef.current = message;
              }
              throw err;
            }
          }}
        />
      ) : null}
    </section>
  );
}
