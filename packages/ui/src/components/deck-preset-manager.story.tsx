import {
  type CollectionPreferences,
  DEFAULT_DECK_PRESET_CONFIG,
  type DeckOverrides,
  type DeckPreset,
  type DeckPresetConfig,
  type RescheduleMode,
} from "@openstudy/domain";
import { useCallback, useState } from "react";
import { DeckOverridesDialog } from "./deck-overrides-dialog";
import { type DeckPresetAssignedDeck, DeckPresetManager } from "./deck-preset-manager";
import type { DeckPresetReschedulePreviewSummary } from "./deck-preset-reschedule-dialog";
import { StudyDaySettingsCard } from "./study-day-settings-card";

const INITIAL_PRESETS: DeckPreset[] = [
  {
    id: "preset-default",
    collectionId: "col-1",
    name: "Default",
    isDefault: true,
    config: DEFAULT_DECK_PRESET_CONFIG,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  },
  {
    id: "preset-intensive",
    collectionId: "col-1",
    name: "Exam Intensive",
    isDefault: false,
    config: {
      ...DEFAULT_DECK_PRESET_CONFIG,
      desiredRetention: 0.94,
      newPerDay: 40,
      reviewSortOrder: "ascending_intervals",
      easyDays: { sun: 0.5, mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 0 },
    },
    createdAt: 1_700_000_001_000,
    updatedAt: 1_700_000_001_000,
  },
];

const INITIAL_DECKS: DeckPresetAssignedDeck[] = [
  { id: "deck-default", name: "Default", path: "Default", presetId: "preset-default" },
  { id: "deck-med", name: "Medicine", path: "Medicine", presetId: "preset-intensive" },
  {
    id: "deck-cardio",
    name: "Cardiology",
    path: "Medicine::Cardiology",
    presetId: "preset-intensive",
  },
];

export function InteractivePresetManager() {
  const [presets, setPresets] = useState<DeckPreset[]>(INITIAL_PRESETS);
  const [decks, setDecks] = useState<DeckPresetAssignedDeck[]>(INITIAL_DECKS);
  const [rescheduleLog, setRescheduleLog] = useState<string>("none");
  const [counter, setCounter] = useState(1);

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4">
      <div className="text-xs text-muted-foreground">
        Last reschedule: <span data-testid="story-last-reschedule">{rescheduleLog}</span>
      </div>
      <DeckPresetManager
        presets={presets}
        decks={decks}
        onCreatePreset={async ({ name, config }) => {
          const nextId = `preset-new-${counter}`;
          setCounter((c) => c + 1);
          setPresets((prev) => [
            ...prev,
            {
              id: nextId,
              collectionId: "col-1",
              name,
              isDefault: false,
              config,
              createdAt: 1_700_000_002_000 + counter,
              updatedAt: 1_700_000_002_000 + counter,
            },
          ]);
          return { presetId: nextId };
        }}
        onUpdatePreset={async ({ presetId, name, config }) => {
          setPresets((prev) => prev.map((p) => (p.id === presetId ? { ...p, name, config } : p)));
        }}
        onDeletePreset={async ({ presetId }) => {
          const defaultId = presets.find((p) => p.isDefault)?.id ?? "preset-default";
          setDecks((prev) =>
            prev.map((d) => (d.presetId === presetId ? { ...d, presetId: defaultId } : d)),
          );
          setPresets((prev) => prev.filter((p) => p.id !== presetId));
        }}
        onPreviewReschedule={async ({
          presetId,
          mode,
        }): Promise<DeckPresetReschedulePreviewSummary> => ({
          presetId,
          mode,
          studyDay: "2026-06-15",
          totalEvaluatedCount: 12,
          affectedCount: mode === "replay_history" ? 5 : 3,
          movedEarlierCount: 2,
          movedLaterCount: mode === "replay_history" ? 3 : 1,
          becameDueTodayOrOverdueCount: 1,
          unchangedDueDateCount: 0,
          averageShiftDays: mode === "replay_history" ? 2.4 : -3.0,
          sampleChanges: [
            {
              cardId: "card-1",
              homeDeckId: "deck-med",
              deckPath: "Medicine",
              notePreview: "Cardiac output formula",
              oldDueDay: "2026-06-25",
              newDueDay: "2026-06-21",
              shiftDays: -4,
              oldIntervalDays: 14,
              newIntervalDays: 10,
            },
          ],
        })}
        onApplyReschedule={async ({
          presetId,
          mode,
        }: {
          presetId: string;
          mode: RescheduleMode;
        }) => {
          const count = mode === "replay_history" ? 5 : 3;
          setRescheduleLog(`${presetId}:${mode}:${count}`);
          return { affectedCount: count };
        }}
      />
    </div>
  );
}

export function InteractiveDeckOverrides() {
  const [open, setOpen] = useState(true);
  const [deckPresetId, setDeckPresetId] = useState("preset-default");
  const [overrides, setOverrides] = useState<DeckOverrides>({});
  const [appliedSubtreePreset, setAppliedSubtreePreset] = useState<string>("none");

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-4">
      <div className="space-y-1 text-xs text-muted-foreground">
        <div>
          Saved preset: <span data-testid="overrides-saved-preset">{deckPresetId}</span>
        </div>
        <div>
          Saved overrides:{" "}
          <span data-testid="overrides-saved-json">{JSON.stringify(overrides)}</span>
        </div>
        <div>
          Subtree applied:{" "}
          <span data-testid="overrides-subtree-applied">{appliedSubtreePreset}</span>
        </div>
      </div>
      <DeckOverridesDialog
        open={open}
        deck={{
          id: "deck-med",
          name: "Medicine",
          path: "Medicine",
          presetId: deckPresetId,
          overrides,
          hasChildren: true,
        }}
        descendantCount={2}
        presets={INITIAL_PRESETS}
        currentStudyDay="2026-06-15"
        onClose={() => setOpen(false)}
        onSave={({ presetId, overrides: nextOverrides }) => {
          setDeckPresetId(presetId);
          setOverrides(nextOverrides);
        }}
        onApplyPresetToSubdecks={({ presetId }) => {
          setDeckPresetId(presetId);
          setAppliedSubtreePreset(presetId);
        }}
      />
    </div>
  );
}

export function InteractiveStudyDaySettings({
  initialPreferences = {
    timezone: "UTC",
    timezoneAutomatic: true,
    dayRolloverHour: 4,
  },
  now,
}: {
  readonly initialPreferences?: CollectionPreferences;
  readonly now?: number;
} = {}) {
  const [prefs, setPrefs] = useState<CollectionPreferences>(initialPreferences);
  const [status, setStatus] = useState<string | null>(null);

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-4">
      <div className="text-xs text-muted-foreground">
        Saved prefs: <span data-testid="study-day-saved-json">{JSON.stringify(prefs)}</span>
      </div>
      <StudyDaySettingsCard
        preferences={prefs}
        currentStudyDay="2026-06-15"
        now={now}
        statusMessage={status}
        onSave={(next: CollectionPreferences) => {
          setPrefs(next);
          setStatus(
            `Saved ${next.timezoneAutomatic ? `Automatic (${next.timezone})` : next.timezone} (${next.dayRolloverHour}:00).`,
          );
        }}
      />
    </div>
  );
}

const STALE_STORY_MESSAGE = "Your Collection changed elsewhere. Please try again.";

function clonePresets(items: readonly DeckPreset[]): DeckPreset[] {
  return items.map((preset) => ({
    ...preset,
    config: {
      ...preset.config,
      fsrsWeights: [...preset.config.fsrsWeights],
      learningStepsMinutes: [...preset.config.learningStepsMinutes],
      relearningStepsMinutes: [...preset.config.relearningStepsMinutes],
      easyDays: { ...preset.config.easyDays },
    },
  }));
}

export function InteractiveStalePresetManager() {
  const [presets, setPresets] = useState<DeckPreset[]>(INITIAL_PRESETS);
  const [decks, setDecks] = useState<DeckPresetAssignedDeck[]>(INITIAL_DECKS);
  const [failNextCreate, setFailNextCreate] = useState(true);
  const [failNextUpdate, setFailNextUpdate] = useState(true);
  const [failNextDelete, setFailNextDelete] = useState(true);
  const [counter, setCounter] = useState(1);

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4">
      <DeckPresetManager
        presets={presets}
        decks={decks}
        onCreatePreset={async ({ name, config }) => {
          if (failNextCreate) {
            setFailNextCreate(false);
            setPresets((prev) => clonePresets(prev));
            throw new Error(STALE_STORY_MESSAGE);
          }
          const nextId = `preset-stale-new-${counter}`;
          setCounter((c) => c + 1);
          setPresets((prev) => [
            ...prev,
            {
              id: nextId,
              collectionId: "col-1",
              name,
              isDefault: false,
              config,
              createdAt: 1_700_000_002_000 + counter,
              updatedAt: 1_700_000_002_000 + counter,
            },
          ]);
          return { presetId: nextId };
        }}
        onUpdatePreset={async ({ presetId, name, config }) => {
          if (failNextUpdate) {
            setFailNextUpdate(false);
            setPresets((prev) => clonePresets(prev));
            throw new Error(STALE_STORY_MESSAGE);
          }
          setPresets((prev) =>
            prev.map((p) =>
              p.id === presetId ? { ...p, name, config, updatedAt: p.updatedAt + 1 } : p,
            ),
          );
        }}
        onDeletePreset={async ({ presetId }) => {
          if (failNextDelete) {
            setFailNextDelete(false);
            setPresets((prev) => clonePresets(prev));
            throw new Error(STALE_STORY_MESSAGE);
          }
          const defaultId = presets.find((p) => p.isDefault)?.id ?? "preset-default";
          setDecks((prev) =>
            prev.map((d) => (d.presetId === presetId ? { ...d, presetId: defaultId } : d)),
          );
          setPresets((prev) => prev.filter((p) => p.id !== presetId));
        }}
      />
    </div>
  );
}

export function InteractiveDeletedTargetPresetManager({
  nonDefaultFirst = false,
  splitCommit = false,
}: {
  readonly nonDefaultFirst?: boolean;
  readonly splitCommit?: boolean;
} = {}) {
  const initialPresets: DeckPreset[] = nonDefaultFirst
    ? [
        {
          id: "preset-other",
          collectionId: "col-1",
          name: "Other Non-Default",
          isDefault: false,
          config: DEFAULT_DECK_PRESET_CONFIG,
          createdAt: 1_700_000_000_000,
          updatedAt: 1_700_000_000_000,
        },
        INITIAL_PRESETS[1] as DeckPreset,
        INITIAL_PRESETS[0] as DeckPreset,
      ]
    : [
        INITIAL_PRESETS[0] as DeckPreset,
        INITIAL_PRESETS[1] as DeckPreset,
        {
          id: "preset-other",
          collectionId: "col-1",
          name: "Other Non-Default",
          isDefault: false,
          config: DEFAULT_DECK_PRESET_CONFIG,
          createdAt: 1_700_000_002_000,
          updatedAt: 1_700_000_002_000,
        },
      ];
  const [presets, setPresets] = useState<DeckPreset[]>(initialPresets);
  const [decks, setDecks] = useState<DeckPresetAssignedDeck[]>(INITIAL_DECKS);
  const [previewLog, setPreviewLog] = useState<string[]>([]);

  const handlePreviewReschedule = useCallback(
    async ({
      presetId,
      mode,
    }: {
      readonly presetId: string;
      readonly mode: RescheduleMode;
    }): Promise<DeckPresetReschedulePreviewSummary> => {
      setPreviewLog((prev) => [...prev, presetId]);
      return {
        presetId,
        mode,
        studyDay: "2026-06-15",
        totalEvaluatedCount: 12,
        affectedCount: 3,
        movedEarlierCount: 2,
        movedLaterCount: 1,
        becameDueTodayOrOverdueCount: 1,
        unchangedDueDateCount: 0,
        averageShiftDays: -3.0,
        sampleChanges: [
          {
            cardId: "card-1",
            homeDeckId: "deck-med",
            deckPath: "Medicine",
            notePreview: "Cardiac output formula",
            oldDueDay: "2026-06-25",
            newDueDay: "2026-06-21",
            shiftDays: -4,
            oldIntervalDays: 14,
            newIntervalDays: 10,
          },
        ],
      };
    },
    [],
  );

  const removePresetAfterRefresh = async (presetId: string) => {
    const defaultId = presets.find((p) => p.isDefault)?.id ?? "preset-default";
    setDecks((prev) =>
      prev.map((d) => (d.presetId === presetId ? { ...d, presetId: defaultId } : d)),
    );
    setPresets((prev) => prev.filter((p) => p.id !== presetId));
    if (splitCommit) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(STALE_STORY_MESSAGE);
  };

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4">
      <output data-testid="story-preview-log" className="block font-mono text-xs">
        {previewLog.join(",")}
      </output>
      <DeckPresetManager
        presets={presets}
        decks={decks}
        onCreatePreset={async () => ({ presetId: "unused" })}
        onUpdatePreset={async () => undefined}
        onDeletePreset={({ presetId }) => removePresetAfterRefresh(presetId)}
        onPreviewReschedule={handlePreviewReschedule}
        onApplyReschedule={({ presetId }) => removePresetAfterRefresh(presetId)}
      />
    </div>
  );
}

export function InteractiveDeletedTargetNonDefaultFirst() {
  return <InteractiveDeletedTargetPresetManager nonDefaultFirst />;
}

export function InteractiveDeletedTargetSplitCommit() {
  return <InteractiveDeletedTargetPresetManager splitCommit />;
}

export type _UnusedConfig = DeckPresetConfig;
