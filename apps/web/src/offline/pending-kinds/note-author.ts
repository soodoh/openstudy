import {
  type CollectionCursor,
  canonicalizeTagKey,
  isSupportedPendingChange,
  isValidOfflineNoteAuthoring,
  OFFLINE_NOTE_AUTHOR_VERSION,
  type PendingNoteAuthoring,
} from "@openstudy/domain";
import { projectNoteAuthoring } from "../note-authoring";
import { describeNoteInstance, noteSubject } from "./note";
import {
  always,
  conflict,
  footprint,
  pendingCheckpoint,
  sendDependencies,
  unverifiedChange,
} from "./shared";
import type { PendingEdit, PendingKind } from "./types";

/**
 * A new Note authoring change saved against `cursor`, once `payload` validates; null when it
 * cannot be saved.
 */
export function buildNoteAuthoring(
  cursor: CollectionCursor,
  payload: unknown,
  operationId?: string,
): PendingNoteAuthoring | null {
  const checkpoint = pendingCheckpoint(cursor, operationId);
  if (!checkpoint || !isValidOfflineNoteAuthoring(payload)) return null;
  const edit: PendingNoteAuthoring = {
    version: OFFLINE_NOTE_AUTHOR_VERSION,
    ...checkpoint,
    command: { type: "note.offline_author", payload },
  };
  return isSupportedPendingChange(edit) ? edit : null;
}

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
  footprint({ edit }) {
    const { id, tags, intent, cards, transitions } = edit.command.payload;
    return footprint({
      notes: [
        {
          noteId: id,
          authored: true,
          // Creating or editing sets the Tags; changing the Note Type keeps them.
          ...(intent.kind === "convert" ? {} : { tags: { set: tags.map(canonicalizeTagKey) } }),
        },
      ],
      authoredCards: {
        created: cards.map((card) => card.id),
        transitioned: transitions.map((transition) => transition.id),
      },
    });
  },
  describe({ edit }) {
    const { fields, tags, noteTypeName, cards, transitions } = edit.command.payload;
    const orphans = transitions.filter(
      ({ trashed, trashReason }) => trashed && trashReason === "orphan",
    ).length;
    return {
      attempt: {
        shape: "note",
        fields,
        tags,
        noteTypeName,
        footer: `Planned Card changes: ${cards.length} new, ${orphans} Orphaned.`,
      },
      hint: "To try again, copy your attempted values and make a new edit using the current Note Type and Cards.",
    };
  },
  describeInstance: (snapshot, { edit }) =>
    describeNoteInstance(snapshot, edit.command.payload.id, (note, noteTypeName) => ({
      shape: "note",
      fields: note.fields,
      tags: note.tags,
      noteTypeName,
    })),
  subject: (snapshot, edit) => noteSubject(snapshot, edit.command.payload.id),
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
