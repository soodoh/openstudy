import type { OFFLINE_NOTE_EDIT_VERSION } from "@openstudy/domain";
import { projectNoteEntry } from "./note";
import { never, unchanged, unverifiedChange } from "./shared";
import type { PendingEdit, PendingKind } from "./types";

/** V1: one legacy single-field edit (`note.edit_field`), replayed with its original semantics. */
export const noteEdit: PendingKind<PendingEdit<typeof OFFLINE_NOTE_EDIT_VERSION>> = {
  label: (edit) => `Edit ${edit.command.payload.fieldName}`,
  projectsOnlyWhenClean: never,
  withDependencies: unchanged,
  project: projectNoteEntry,
  unverifiedMessage: unverifiedChange,
  route: "change",
  // A V1 edit applies exactly one revision.
  acceptsReceipt: (edit, receipt) => receipt.resultingRevision === edit.baseRevision + 1,
};
