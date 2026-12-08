import type { OFFLINE_NOTE_AUTHOR_VERSION } from "@openstudy/domain";
import { always, sendDependencies, unverifiedChange } from "./shared";
import type { PendingEdit, PendingKind } from "./types";

type NoteAuthoring = PendingEdit<typeof OFFLINE_NOTE_AUTHOR_VERSION>;

const labels = {
  create: "Create Note",
  update: "Edit Note and Cards",
  convert: "Change Note Type",
} satisfies Record<NoteAuthoring["command"]["payload"]["intent"]["kind"], string>;

/** V3: create a Note, edit a Note with its Cards, or change its Note Type. */
export const noteAuthor: PendingKind<NoteAuthoring> = {
  label: (edit) => labels[edit.command.payload.intent.kind],
  projectsOnlyWhenClean: always,
  withDependencies: sendDependencies,
  unverifiedMessage: unverifiedChange,
  route: "change",
};
