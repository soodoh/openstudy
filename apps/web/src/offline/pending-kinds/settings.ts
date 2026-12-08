import type { OFFLINE_STUDY_SETTINGS_VERSION } from "@openstudy/domain";
import { studySettingsLabel } from "../study-settings";
import { always, sendDependencies } from "./shared";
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
};
