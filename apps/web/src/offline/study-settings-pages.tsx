import {
  type CollectionSnapshot,
  DEFAULT_TIMEZONE_AUTOMATIC,
  type Deck,
  getDeckAncestorIds,
  resolveDeckPath,
} from "@openstudy/domain";
import { getStudyDay } from "@openstudy/scheduler";
import {
  DeckOverridesDialog,
  DeckPresetManager,
  ExamDeadlineDialog,
  StudyDaySettingsCard,
} from "@openstudy/ui";
import { useMemo, useState } from "react";
import { resolveAutomaticTimezonePreview } from "../lib/automatic-timezone";
import { enqueuePendingChanges } from "./browser-pending-queue";
import { planStudySettings } from "./pending-plans";
import { unavailableMessage } from "./pending-queue";
import type { OfflineReplicaView } from "./replica";
import type { OfflineStudySettingsIntent } from "./study-settings";

interface OfflineSettingsProps {
  readonly replica: OfflineReplicaView;
  /** The canonical snapshot with this device's Pending Changes applied. */
  readonly snapshot: CollectionSnapshot;
}

function canWrite({ writesAllowed, sync }: OfflineReplicaView): boolean {
  return writesAllowed && !sync.needsReseed;
}

function ReadOnlyNotice({ replica }: { readonly replica: OfflineReplicaView }) {
  return canWrite(replica) ? null : (
    <p role="status">
      This offline Collection is read-only. Reconnect to change settings on this device.
    </p>
  );
}

async function save(replica: OfflineReplicaView, intent: OfflineStudySettingsIntent) {
  const saved = await enqueuePendingChanges(
    { generation: replica.generation },
    planStudySettings(intent),
  );
  if (saved.status !== "saved") {
    throw new Error(unavailableMessage(saved) ?? "These settings were not saved on this device.");
  }
  return saved.result;
}

/** Deck Preset management without bulk rescheduling, which stays online-only. */
export function OfflineDeckPresets({ replica, snapshot }: OfflineSettingsProps) {
  const decksById = useMemo(
    () => new Map(snapshot.decks.map((deck) => [deck.id, deck])),
    [snapshot.decks],
  );
  const decks = snapshot.decks
    .filter(({ trashedAt }) => trashedAt === null)
    .map(({ id, name, presetId }) => ({
      id,
      name,
      presetId,
      path: resolveDeckPath(id, decksById) ?? name,
    }));
  return (
    <div id="offline-page-title" tabIndex={-1} className="space-y-4">
      <ReadOnlyNotice replica={replica} />
      <DeckPresetManager
        presets={snapshot.deckPresets}
        decks={decks}
        busy={!canWrite(replica)}
        onCreatePreset={async ({ name, config }) => {
          const { presetId } = await save(replica, { kind: "deck_preset_create", name, config });
          if (!presetId) throw new Error("The Deck Preset was not saved on this device.");
          return { presetId };
        }}
        onUpdatePreset={async ({ presetId, name, config }) => {
          await save(replica, { kind: "deck_preset_update", presetId, name, config });
        }}
        onDeletePreset={async ({ presetId }) => {
          await save(replica, { kind: "deck_preset_delete", presetId });
        }}
      />
    </div>
  );
}

export function OfflineStudyDaySettings({ replica, snapshot }: OfflineSettingsProps) {
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { collection } = snapshot;
  const preferences = {
    timezone: collection.timezone,
    timezoneAutomatic: collection.timezoneAutomatic ?? DEFAULT_TIMEZONE_AUTOMATIC,
    dayRolloverHour: collection.dayRolloverHour,
  };
  return (
    <section className="space-y-4">
      <ReadOnlyNotice replica={replica} />
      <StudyDaySettingsCard
        preferences={preferences}
        currentStudyDay={getStudyDay(Date.now(), collection)}
        resolveAutomaticTimezone={resolveAutomaticTimezonePreview}
        busy={busy || !canWrite(replica)}
        statusMessage={status}
        errorMessage={error}
        onSave={async (after) => {
          setBusy(true);
          setStatus(null);
          setError(null);
          try {
            await save(replica, { kind: "collection_preferences", after });
            const zoneLabel = after.timezoneAutomatic
              ? `Automatic (${after.timezone})`
              : after.timezone;
            setStatus(
              `Saved on this device: Study Days use ${zoneLabel} and start at ${String(after.dayRolloverHour).padStart(2, "0")}:00.`,
            );
          } catch (failure) {
            setError(failure instanceof Error ? failure.message : "Settings were not saved.");
          } finally {
            setBusy(false);
          }
        }}
      />
      <p className="text-sm text-muted-foreground">
        Other settings are available when you reconnect.
      </p>
    </section>
  );
}

function inheritedExamDeadline(deck: Deck, decksById: ReadonlyMap<string, Deck>) {
  for (const id of getDeckAncestorIds(deck.id, decksById).reverse()) {
    const examDeadline = decksById.get(id)?.overrides.examDeadline;
    if (examDeadline)
      return {
        examDeadline,
        sourceDeckId: id,
        sourceDeckPath: resolveDeckPath(id, decksById) ?? id,
      };
  }
  return null;
}

/** Preset assignment, overrides, and Exam Deadline for one Deck. */
export function OfflineDeckSettings({
  replica,
  snapshot,
  deckId,
}: OfflineSettingsProps & { readonly deckId: string }) {
  const [open, setOpen] = useState<"overrides" | "exam" | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const decksById = useMemo(
    () => new Map(snapshot.decks.map((deck) => [deck.id, deck])),
    [snapshot.decks],
  );
  const deck = decksById.get(deckId);
  if (!deck || deck.trashedAt !== null || !canWrite(replica)) return null;
  const path = resolveDeckPath(deck.id, decksById) ?? deck.name;
  const descendants = snapshot.decks.filter(
    (row) => row.trashedAt === null && getDeckAncestorIds(row.id, decksById).includes(deck.id),
  ).length;
  const currentStudyDay = getStudyDay(Date.now(), snapshot.collection);
  async function saveDeck(intent: OfflineStudySettingsIntent, message: string) {
    setStatus(null);
    await save(replica, intent);
    setStatus(message);
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-4">
        <button type="button" className="underline" onClick={() => setOpen("overrides")}>
          Deck Preset &amp; overrides
        </button>
        <button type="button" className="underline" onClick={() => setOpen("exam")}>
          Exam Deadline
        </button>
      </div>
      {status ? <p role="status">{status}</p> : null}
      <DeckOverridesDialog
        open={open === "overrides"}
        deck={{ ...deck, path, hasChildren: descendants > 0 }}
        descendantCount={descendants}
        presets={snapshot.deckPresets}
        currentStudyDay={currentStudyDay}
        onClose={() => setOpen(null)}
        onSave={({ presetId, overrides }) =>
          saveDeck(
            { kind: "deck_settings", deckId: deck.id, presetId, overrides },
            "Deck settings saved on this device.",
          )
        }
        onApplyPresetToSubdecks={({ presetId }) =>
          saveDeck(
            { kind: "deck_preset_apply_to_subdecks", deckId: deck.id, presetId },
            "Deck Preset applied to subdecks on this device.",
          )
        }
      />
      <ExamDeadlineDialog
        open={open === "exam"}
        deck={{
          id: deck.id,
          name: deck.name,
          path,
          ownExamDeadline: deck.overrides.examDeadline ?? null,
          inheritedExamDeadline: inheritedExamDeadline(deck, decksById),
        }}
        currentStudyDay={currentStudyDay}
        onClose={() => setOpen(null)}
        onSave={({ examDeadline }) =>
          saveDeck(
            { kind: "deck_settings", deckId: deck.id, overrides: { examDeadline } },
            examDeadline
              ? "Exam Deadline saved on this device."
              : "Exam Deadline removed on this device.",
          )
        }
      />
    </div>
  );
}
