import {
  type CollectionSnapshot,
  canonicalizeTagKey,
  isOfflineEditableField,
  isSupportedPendingNoteChange,
  mergeOfflineNoteTags,
  type Note,
  OFFLINE_NOTE_AUTHOR_VERSION,
  OFFLINE_NOTE_EDIT_VERSION,
  type OfflineNoteChange,
} from "@openstudy/domain";
import { LEECH_TAG } from "@openstudy/scheduler";
import { applyOfflineTrashChange } from "../offline-trash";
import { affectsLeechTag } from "../review-undo";
import type { OfflinePendingChange } from "../sync-ledger";
import { text } from "./shared";
import type { ChangeView, OverlayRows, ReseedProblem } from "./types";

/** A Note change's heading suffix: the Note's sort field, or its ID. */
export function noteSubject(snapshot: CollectionSnapshot, noteId: string): string {
  return snapshot.notes.find(({ id }) => id === noteId)?.sortFieldNormalized || noteId;
}

/** The Instance's active Note, shown by `show`; otherwise why it is unavailable. */
export function describeNoteInstance(
  snapshot: CollectionSnapshot,
  noteId: string,
  show: (note: Note, noteTypeName: string | undefined) => ChangeView,
): ChangeView {
  const note = snapshot.notes.find(({ id }) => id === noteId);
  if (!note || note.trashedAt !== null)
    return text("This Note was deleted or is no longer available.");
  return show(note, snapshot.noteTypes.find(({ id }) => id === note.noteTypeId)?.name);
}

/** A field's current value on the Instance. */
export function fieldValue(note: Note, fieldName: string): ChangeView {
  return text(note.fields[fieldName] ?? "This field is no longer available.");
}

/** A Note field this device may edit offline, with its current value; undefined otherwise. */
export function editableNoteField(
  snapshot: CollectionSnapshot,
  note: Note,
  fieldName: string,
): string | undefined {
  const field = snapshot.noteTypes
    .find(({ id }) => id === note.noteTypeId)
    ?.fields.find(({ name }) => name === fieldName);
  return field && isOfflineEditableField(field.kind) && Object.hasOwn(note.fields, fieldName)
    ? note.fields[fieldName]
    : undefined;
}

/** A V1 or V2 change whose Note, or the field it edits, the Instance no longer offers. */
export function recheckNote(
  snapshot: CollectionSnapshot,
  noteId: string,
  fieldName: string | undefined,
): ReseedProblem | undefined {
  const note = snapshot.notes.find(({ id }) => id === noteId);
  if (!note || note.trashedAt !== null)
    return {
      kind: "held",
      message: "This Note is no longer available. Your Pending Change remains on this device.",
    };
  if (fieldName !== undefined && editableNoteField(snapshot, note, fieldName) === undefined)
    return {
      kind: "held",
      message: "This Note field is no longer compatible with your Pending Change.",
    };
  return undefined;
}

function projectNote(note: Note, entry: OfflinePendingChange): Note {
  // Proposed resolutions live in Sync Hub until verified. New local work
  // must not depend on a rejected or still-unverified proposal.
  const edit = entry.original ?? entry.edit;
  if (
    note.trashedAt !== null ||
    !isSupportedPendingNoteChange(edit) ||
    edit.command.payload.id !== note.id
  )
    return note;
  if (edit.version === OFFLINE_NOTE_EDIT_VERSION) {
    const { fieldName, value } = edit.command.payload;
    return { ...note, fields: { ...note.fields, [fieldName]: value } };
  }
  if (edit.version === OFFLINE_NOTE_AUTHOR_VERSION) return note;
  const { change } = edit.command.payload;
  switch (change.kind) {
    case "field":
      return { ...note, fields: { ...note.fields, [change.fieldName]: change.value } };
    case "tags":
      return { ...note, tags: mergeOfflineNoteTags(note.tags, change) };
    case "trash":
      return { ...note, trashedAt: 0 };
    default: {
      const exhaustive: never = change;
      return exhaustive;
    }
  }
}

/** Overlays a V1 or V2 Note change. A missing Note is a no-op, not a skip. */
export function projectNoteEntry(rows: OverlayRows, entry: OfflinePendingChange): "applied" {
  const { notes } = rows;
  const edit = entry.original ?? entry.edit;
  if (!isSupportedPendingNoteChange(edit)) return "applied";
  const { id } = edit.command.payload;
  const note = notes.get(id);
  if (!note) return "applied";
  const local = projectNote(note, entry);
  if (note.trashedAt === null && local.trashedAt !== null) {
    // Like `note.trash`: its active Cards move to Trash with it.
    notes.set(id, { ...local, trashedAt: null });
    applyOfflineTrashChange(rows, { kind: "trash_note", id }, entry.authoredAt ?? local.trashedAt);
  } else notes.set(id, local);
  return "applied";
}

function tagKeys(change: Extract<OfflineNoteChange, { kind: "tags" }>): string[] {
  return [...change.add, ...change.remove].map(canonicalizeTagKey);
}

/** Only a change that read a previous device-local result depends on it. */
export function noteChangeDependencies(
  pending: readonly OfflinePendingChange[],
  noteId: string,
  change: OfflineNoteChange,
): string[] {
  const tagMembership = new Set(change.kind === "tags" ? tagKeys(change) : []);
  const dependencies = new Set<string>();
  for (const entry of pending) {
    const { id, edit } = entry;
    if (!isSupportedPendingNoteChange(edit)) {
      if (
        (affectsLeechTag(entry, noteId) &&
          (change.kind === "trash" || tagMembership.has(LEECH_TAG))) ||
        entry.localTrash?.noteIds.includes(noteId)
      ) {
        dependencies.add(id);
      }
      continue;
    }
    if (edit.command.payload.id !== noteId) continue;
    if (edit.version === OFFLINE_NOTE_AUTHOR_VERSION || change.kind === "trash")
      dependencies.add(id);
    else if (edit.version === OFFLINE_NOTE_EDIT_VERSION) {
      if (change.kind === "field" && edit.command.payload.fieldName === change.fieldName)
        dependencies.add(id);
    } else {
      const previous = edit.command.payload.change;
      if (
        change.kind === "field" &&
        previous.kind === "field" &&
        previous.fieldName === change.fieldName
      )
        dependencies.add(id);
      if (previous.kind === "tags" && tagKeys(previous).some((key) => tagMembership.has(key)))
        dependencies.add(id);
    }
  }
  return [...dependencies];
}
