import type { OFFLINE_NOTE_EDIT_VERSION } from "@openstudy/domain";
import {
  describeNoteInstance,
  fieldValue,
  noteSubject,
  projectNoteEntry,
  recheckNote,
} from "./note";
import { footprint, never, text, unchanged, unverifiedChange } from "./shared";
import type { PendingEdit, PendingKind } from "./types";

/** V1: one legacy single-field edit (`note.edit_field`), replayed with its original semantics. */
export const noteEdit: PendingKind<PendingEdit<typeof OFFLINE_NOTE_EDIT_VERSION>> = {
  label: (edit) => `Edit ${edit.command.payload.fieldName}`,
  projectsOnlyWhenClean: never,
  withDependencies: unchanged,
  project: projectNoteEntry,
  recheck: (snapshot, edit) =>
    recheckNote(snapshot, edit.command.payload.id, edit.command.payload.fieldName),
  unverifiedMessage: unverifiedChange,
  route: "change",
  footprint: ({ edit }) =>
    footprint({
      notes: [{ noteId: edit.command.payload.id, fields: [edit.command.payload.fieldName] }],
    }),
  describe: ({ edit }) => ({
    attempt: text(`${edit.command.payload.fieldName}: ${edit.command.payload.value}`),
  }),
  describeInstance: (snapshot, { edit }) =>
    describeNoteInstance(snapshot, edit.command.payload.id, (note) =>
      fieldValue(note, edit.command.payload.fieldName),
    ),
  subject: (snapshot, edit) => noteSubject(snapshot, edit.command.payload.id),
  // A V1 edit applies exactly one revision.
  acceptsReceipt: (edit, receipt) => receipt.resultingRevision === edit.baseRevision + 1,
};
