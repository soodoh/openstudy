import type { OFFLINE_NOTE_CHANGE_VERSION } from "@openstudy/domain";
import { projectNoteEntry, recheckNote } from "./note";
import { conflict, sendDependencies, unverifiedChange } from "./shared";
import type { PendingEdit, PendingKind } from "./types";

/** V2: a Note field, Tag, or move-to-Trash change. */
export const noteChange: PendingKind<PendingEdit<typeof OFFLINE_NOTE_CHANGE_VERSION>> = {
  label(edit) {
    const { change } = edit.command.payload;
    switch (change.kind) {
      case "field":
        return `Edit ${change.fieldName}`;
      case "tags":
        return "Edit Tags";
      case "trash":
        return "Move Note to Trash";
      default: {
        const exhaustive: never = change;
        return exhaustive;
      }
    }
  },
  // A field or Tag edit merges independently; moving the Note to Trash hides it entirely.
  projectsOnlyWhenClean: (edit) => edit.command.payload.change.kind === "trash",
  withDependencies: sendDependencies,
  project: projectNoteEntry,
  recheck(snapshot, edit) {
    const { id, change } = edit.command.payload;
    return recheckNote(snapshot, id, change.kind === "field" ? change.fieldName : undefined);
  },
  unverifiedMessage: unverifiedChange,
  route: "change",
  rejection: (edit, { code, currentRevision }) =>
    code === "INVARIANT_VIOLATION" &&
    currentRevision !== undefined &&
    edit.command.payload.resolution
      ? conflict(
          "This resolution is not valid. Try a different merged edit or keep the Instance value.",
          currentRevision,
          true,
        )
      : undefined,
};
