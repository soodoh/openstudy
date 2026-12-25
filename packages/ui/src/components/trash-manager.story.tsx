import { type CleanupPreferences, DEFAULT_CLEANUP_PREFERENCES } from "@openstudy/domain";
import { useState } from "react";
import { CleanupSettingsCard } from "./cleanup-settings-card";
import {
  TrashManager,
  type TrashManagerActiveDeckOption,
  type TrashManagerItem,
  type TrashPurgePayload,
  type TrashRestorePayload,
} from "./trash-manager";

const INITIAL_ACTIVE_DECKS: readonly TrashManagerActiveDeckOption[] = [
  { id: "deck-default", name: "Default", path: "Default", isDefault: true },
  { id: "deck-science", name: "Science", path: "Science", isDefault: false },
];

const BASE_TIME = Date.UTC(2026, 6, 1, 12, 0, 0);
const MS_PER_DAY = 86_400_000;

const INITIAL_ITEMS: readonly TrashManagerItem[] = [
  {
    kind: "deck",
    id: "deck-old-fr",
    name: "French",
    path: "Languages::French",
    parentDeckId: null,
    parentIsTrashed: false,
    containedCardCount: 4,
    trashedAt: BASE_TIME - 3 * MS_PER_DAY,
    purgeAt: BASE_TIME + 27 * MS_PER_DAY,
    daysUntilPurge: 27,
  },
  {
    kind: "note",
    id: "note-trashed-deck",
    noteTypeId: "nt-basic",
    noteTypeName: "Basic",
    previewText: "Bonjour — Hello",
    cardCount: 1,
    tags: ["french"],
    originalDeckIds: ["deck-old-fr"],
    needsTargetDeck: true,
    trashedAt: BASE_TIME - 5 * MS_PER_DAY,
    purgeAt: BASE_TIME + 25 * MS_PER_DAY,
    daysUntilPurge: 25,
  },
  {
    kind: "orphaned_card",
    id: "card-orphan-1",
    noteId: "note-cloze-9",
    noteTypeId: "nt-cloze",
    noteTypeName: "Cloze",
    templateName: "Cloze 2",
    generationKey: "c2",
    notePreviewText: "Mitochondria generate ATP.",
    deckId: "deck-science",
    deckPath: "Science",
    noteIsTrashed: false,
    reps: 12,
    lapses: 1,
    trashedAt: BASE_TIME - 1 * MS_PER_DAY,
    purgeAt: BASE_TIME + 29 * MS_PER_DAY,
    daysUntilPurge: 29,
  },
];

export function InteractiveTrash() {
  const [items, setItems] = useState<readonly TrashManagerItem[]>(INITIAL_ITEMS);
  const [status, setStatus] = useState<string | null>(null);
  const [lastAction, setLastAction] = useState<string>("none");

  const handleRestore = (payload: TrashRestorePayload) => {
    const restoredIds = new Set([...payload.deckIds, ...payload.noteIds, ...payload.cardIds]);
    setItems((prev) => prev.filter((item) => !restoredIds.has(item.id)));
    const targetSuffix = payload.targetDeckId ? ` -> ${payload.targetDeckId}` : "";
    setLastAction(`restore:${[...restoredIds].join(",")}${targetSuffix}`);
    setStatus(`Restored ${restoredIds.size} item(s).`);
  };

  const handlePurge = (payload: TrashPurgePayload) => {
    if (payload.emptyAll) {
      setItems([]);
      setLastAction("purge:all");
      setStatus("Emptied Trash permanently.");
      return;
    }
    const purgedIds = new Set([
      ...(payload.deckIds ?? []),
      ...(payload.noteIds ?? []),
      ...(payload.cardIds ?? []),
    ]);
    setItems((prev) => prev.filter((item) => !purgedIds.has(item.id)));
    setLastAction(`purge:${[...purgedIds].join(",")}`);
    setStatus(`Permanently deleted ${purgedIds.size} item(s).`);
  };

  return (
    <div className="mx-auto max-w-4xl space-y-4 p-6">
      <output
        data-testid="trash-last-action"
        className="block font-mono text-xs text-muted-foreground"
      >
        {lastAction}
      </output>
      <TrashManager
        items={items}
        activeDecks={INITIAL_ACTIVE_DECKS}
        retentionDays={30}
        statusMessage={status}
        onDismissStatus={() => setStatus(null)}
        onRestoreItems={handleRestore}
        onPurgeItems={handlePurge}
        onEditOrphanedNote={(item) => {
          setLastAction(`edit-orphan:${item.noteId}:${item.id}`);
          setStatus(`Opened Note editor for ${item.noteId}.`);
        }}
      />
    </div>
  );
}

export function InteractiveCleanupSettings() {
  const [prefs, setPrefs] = useState<CleanupPreferences>(DEFAULT_CLEANUP_PREFERENCES);
  const [status, setStatus] = useState<string | null>(null);

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-6">
      <output
        data-testid="saved-cleanup-prefs"
        className="block font-mono text-xs text-muted-foreground"
      >
        {JSON.stringify(prefs)}
      </output>
      <CleanupSettingsCard
        preferences={prefs}
        timezone="UTC"
        statusMessage={status}
        onSave={(next) => {
          setPrefs(next);
          setStatus("Saved cleanup settings.");
        }}
      />
    </div>
  );
}

export function InteractiveStaleCleanupSettings() {
  const [prefs, setPrefs] = useState<CleanupPreferences>(DEFAULT_CLEANUP_PREFERENCES);
  const [failNextSave, setFailNextSave] = useState(true);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-6">
      <output
        data-testid="saved-cleanup-prefs"
        className="block font-mono text-xs text-muted-foreground"
      >
        {JSON.stringify(prefs)}
      </output>
      <CleanupSettingsCard
        preferences={{ ...prefs }}
        timezone="UTC"
        statusMessage={status}
        errorMessage={error}
        onSave={(next) => {
          setStatus(null);
          setError(null);
          if (failNextSave) {
            setFailNextSave(false);
            setPrefs((prev) => ({ ...prev }));
            setError("Your Collection changed elsewhere. Please try again.");
            return;
          }
          setPrefs(next);
          setStatus("Saved cleanup settings.");
        }}
      />
    </div>
  );
}
