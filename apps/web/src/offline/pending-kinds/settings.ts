import {
  type CollectionCursor,
  isSupportedPendingChange,
  OFFLINE_STUDY_SETTINGS_VERSION,
  type OfflineStudySettingsChange,
  type PendingStudySettingsChange,
} from "@openstudy/domain";
import {
  describeStudySettingsChange,
  instanceStudySettings,
  projectStudySettingsChange,
  rebaseStudySettingsChange,
  settingsAccess,
  studySettingsDeckIds,
  studySettingsLabel,
} from "../study-settings";
import type { OfflinePendingChange } from "../sync-ledger";
import { always, conflict, footprint, pendingCheckpoint, sendDependencies, text } from "./shared";
import type { PendingEdit, PendingKind } from "./types";

/** Whether `pending` holds any supported offline Collection Study Day preferences change. */
export function hasPendingCollectionPreferences(
  pending: readonly OfflinePendingChange[] | undefined,
): boolean {
  return (
    pending?.some(
      ({ edit }) =>
        isSupportedPendingChange(edit) &&
        edit.version === OFFLINE_STUDY_SETTINGS_VERSION &&
        edit.command.payload.change.kind === "collection_preferences",
    ) ?? false
  );
}

/** A new settings change saved against `cursor`; null when it cannot be saved. */
export function buildStudySettingsChange(
  cursor: CollectionCursor,
  change: OfflineStudySettingsChange,
  operationId?: string,
): PendingStudySettingsChange | null {
  const checkpoint = pendingCheckpoint(cursor, operationId);
  if (!checkpoint) return null;
  const edit = {
    version: OFFLINE_STUDY_SETTINGS_VERSION,
    ...checkpoint,
    command: { type: "study_settings.offline_change", payload: { change, dependsOn: [] } },
  } as const;
  return isSupportedPendingChange(edit) ? edit : null;
}

/** V8: Collection preferences, a Deck Preset, or a Deck's study settings. */
export const settings: PendingKind<PendingEdit<typeof OFFLINE_STUDY_SETTINGS_VERSION>> = {
  label: (edit) => studySettingsLabel(edit.command.payload.change),
  // Rejected settings must not keep shaping local study rules.
  projectsOnlyWhenClean: always,
  withDependencies: sendDependencies,
  project: ({ settings }, { edit, authoredAt }) =>
    projectStudySettingsChange(settings, edit.command.payload.change, authoredAt ?? 0)
      ? "applied"
      : "skipped",
  unverifiedMessage:
    "The Instance cannot verify whether this settings change ran or can be safely replayed. It remains on this device.",
  route: "change",
  footprint({ edit }) {
    const { change } = edit.command.payload;
    return footprint({
      decks: studySettingsDeckIds(change).map((deckId) => ({ deckId, effect: "settings" })),
      settings: settingsAccess(change),
    });
  },
  describe: ({ edit }) => ({
    attempt: {
      shape: "study-settings",
      rows: describeStudySettingsChange(edit.command.payload.change),
    },
  }),
  describeInstance(snapshot, { edit }) {
    const rows = instanceStudySettings(snapshot, edit.command.payload.change);
    return rows
      ? { shape: "study-settings", rows }
      : text("This Deck or Deck Preset is no longer available.");
  },
  rewrite(snapshot, entry, choice, operationId) {
    // Reapply the attempted fields over the Instance values shown in Sync Hub.
    const change = rebaseStudySettingsChange(snapshot, entry.edit.command.payload.change);
    const edit =
      choice.kind === "apply" &&
      change &&
      buildStudySettingsChange(snapshot.cursor, change, operationId);
    return edit ? { ...entry, edit, problem: undefined } : null;
  },
  rejection: (_edit, { code, error, currentRevision }) =>
    code === "OFFLINE_SETTINGS_CONFLICT" && currentRevision !== undefined
      ? conflict(
          `${error ?? "These settings changed on the Instance."} Your attempted settings were kept.`,
          currentRevision,
        )
      : undefined,
};
