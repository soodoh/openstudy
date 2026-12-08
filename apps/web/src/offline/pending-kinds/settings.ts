import type { OFFLINE_STUDY_SETTINGS_VERSION } from "@openstudy/domain";
import { studySettingsLabel } from "../study-settings";
import { always, conflict, sendDependencies } from "./shared";
import type { PendingEdit, PendingKind } from "./types";

/** V8: Collection preferences, a Deck Preset, or a Deck's study settings. */
export const settings: PendingKind<PendingEdit<typeof OFFLINE_STUDY_SETTINGS_VERSION>> = {
  label: (edit) => studySettingsLabel(edit.command.payload.change),
  // Rejected settings must not keep shaping local study rules.
  projectsOnlyWhenClean: always,
  withDependencies: sendDependencies,
  unverifiedMessage:
    "The Instance cannot verify whether this settings change ran or can be safely replayed. It remains on this device.",
  route: "change",
  rejection: (_edit, { code, error, currentRevision }) =>
    code === "OFFLINE_SETTINGS_CONFLICT" && currentRevision !== undefined
      ? conflict(
          `${error ?? "These settings changed on the Instance."} Your attempted settings were kept.`,
          currentRevision,
        )
      : undefined,
};
