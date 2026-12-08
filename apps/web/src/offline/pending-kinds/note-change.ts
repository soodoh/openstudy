import {
  type CollectionCursor,
  isValidOfflineNoteChangePayload,
  OFFLINE_NOTE_CHANGE_VERSION,
  type OfflineNoteChange,
  type PendingNoteChange,
} from "@openstudy/domain";
import { editableNoteField, projectNoteEntry, recheckNote } from "./note";
import { conflict, pendingCheckpoint, sendDependencies, unverifiedChange } from "./shared";
import type { PendingEdit, PendingKind } from "./types";

/** A new Note change saved against `cursor`; null when it cannot be saved. */
export function buildNoteChange(
  cursor: CollectionCursor,
  id: string,
  change: OfflineNoteChange,
  resolution: boolean,
  operationId?: string,
): PendingNoteChange | null {
  const checkpoint = pendingCheckpoint(cursor, operationId);
  const payload = { id, change, resolution, dependsOn: [] };
  if (!checkpoint || !isValidOfflineNoteChangePayload(payload)) return null;
  return {
    version: OFFLINE_NOTE_CHANGE_VERSION,
    ...checkpoint,
    command: { type: "note.offline_change", payload },
  };
}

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
  rewrite(snapshot, entry, choice, operationId) {
    const original = entry.original ?? entry.edit;
    const { id, change } = original.command.payload;
    const note = snapshot.notes.find((row) => row.id === id && row.trashedAt === null);
    if (!note) return null;
    let next = change;
    if (change.kind === "field") {
      const before = editableNoteField(snapshot, note, change.fieldName);
      if (before === undefined) return null;
      next = { ...change, before, value: choice.kind === "merge" ? choice.value : change.value };
    } else if (choice.kind === "merge") return null;
    const edit = buildNoteChange(snapshot.cursor, id, next, true, operationId);
    if (!edit) return null;
    return {
      ...entry,
      original,
      edit,
      problem: undefined,
      // Only a resolution that keeps the attempted value releases dependent work.
      releasesDependents:
        choice.kind === "apply" || (change.kind === "field" && choice.value === change.value),
    };
  },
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
