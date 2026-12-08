import {
  type CollectionCursor,
  canonicalizeTagKey,
  isValidOfflineNoteChangePayload,
  OFFLINE_NOTE_CHANGE_VERSION,
  type OfflineNoteChange,
  type PendingNoteChange,
} from "@openstudy/domain";
import {
  describeNoteInstance,
  editableNoteField,
  fieldValue,
  noteSubject,
  projectNoteEntry,
  recheckNote,
} from "./note";
import {
  conflict,
  footprint,
  pendingCheckpoint,
  sendDependencies,
  text,
  unverifiedChange,
} from "./shared";
import type { ChangeView, NoteWrite, PendingEdit, PendingKind } from "./types";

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

function attempted(change: OfflineNoteChange): ChangeView {
  switch (change.kind) {
    case "field":
      return text(`${change.fieldName}: ${change.value}`);
    case "tags":
      return text(
        `Add: ${change.add.join(", ") || "None"} · Remove: ${change.remove.join(", ") || "None"}`,
      );
    case "trash":
      return text("Move this Note and its Cards to Trash.");
    default: {
      const exhaustive: never = change;
      return exhaustive;
    }
  }
}

/** What a change wrote to its Note; a rewrite keeps the Note, kind, field and Tag deltas. */
function noteWrite(id: string, change: OfflineNoteChange): NoteWrite {
  switch (change.kind) {
    case "field":
      return { noteId: id, fields: [change.fieldName] };
    case "tags":
      return {
        noteId: id,
        tags: {
          add: change.add.map(canonicalizeTagKey),
          remove: change.remove.map(canonicalizeTagKey),
        },
      };
    case "trash":
      return { noteId: id, trashed: true };
    default: {
      const exhaustive: never = change;
      return exhaustive;
    }
  }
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
  footprint({ edit, original }) {
    const { id, change } = (original ?? edit).command.payload;
    return footprint({ notes: [noteWrite(id, change)] });
  },
  describe({ edit, original }) {
    const before = (original ?? edit).command.payload.change;
    const after = edit.command.payload.change;
    return {
      attempt: attempted(before),
      ...(original &&
      before.kind === "field" &&
      after.kind === "field" &&
      before.value !== after.value
        ? { proposed: attempted(after) }
        : {}),
    };
  },
  describeInstance: (snapshot, { edit }) =>
    describeNoteInstance(snapshot, edit.command.payload.id, (note) => {
      const { change } = edit.command.payload;
      switch (change.kind) {
        case "field":
          return fieldValue(note, change.fieldName);
        case "tags":
          return text(note.tags.join(", ") || "No Tags");
        case "trash":
          return { shape: "note", fields: note.fields, tags: note.tags };
        default: {
          const exhaustive: never = change;
          return exhaustive;
        }
      }
    }),
  subject: (snapshot, edit) => noteSubject(snapshot, edit.command.payload.id),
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
