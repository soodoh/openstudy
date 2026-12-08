import type { OFFLINE_NOTE_AUTHOR_VERSION } from "@openstudy/domain";
import { projectNoteAuthoring } from "../note-authoring";
import { always, conflict, sendDependencies, unverifiedChange } from "./shared";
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
  project: (rows, { edit, authoredAt }, ctx) =>
    projectNoteAuthoring(rows, edit.command.payload, {
      types: ctx.types,
      collectionId: ctx.collectionId,
      now: authoredAt ?? 0,
      nextPosition: ctx.nextPosition,
    })
      ? "applied"
      : "skipped",
  unverifiedMessage: unverifiedChange,
  route: "change",
  rejection(_edit, { code, currentRevision }) {
    if (code === "OFFLINE_NOTE_CONFLICT" && currentRevision !== undefined)
      return conflict(
        "The Note or its Card generation inputs changed on the Instance. The entire attempted change was kept.",
        currentRevision,
      );
    // Cleanup may have collected a verified upload. The pull removes it, and its saved bytes are
    // queued again ahead of this change; anything else stays held.
    if (code === "OFFLINE_DEPENDENCY_UNVERIFIED") return { kind: "pull-then-recheck" };
    return undefined;
  },
};
