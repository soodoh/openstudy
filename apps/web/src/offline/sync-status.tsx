import {
  type CollectionSnapshot,
  isSupportedPendingChange,
  isSupportedPendingNoteChange,
  MAX_OFFLINE_NOTE_FIELD_LENGTH,
  type Note,
  OFFLINE_DECK_CHANGE_VERSION,
  OFFLINE_MEDIA_UPLOAD_VERSION,
  OFFLINE_NOTE_AUTHOR_VERSION,
  OFFLINE_NOTE_CHANGE_VERSION,
  OFFLINE_NOTE_EDIT_VERSION,
  OFFLINE_RATING_VERSION,
  OFFLINE_REVIEW_UNDO_VERSION,
  OFFLINE_STUDY_SETTINGS_VERSION,
  OFFLINE_TRASH_VERSION,
  type OfflineTrashChange,
  type SupportedPendingChange,
  type SupportedPendingNoteChange,
} from "@openstudy/domain";
import { type ReactNode, useId, useMemo, useRef, useState } from "react";
import { DeckChangeAttempt, DeckInstanceValue, deckPathLookup } from "./deck-change-status";
import { resolvedDeckChange } from "./deck-hierarchy";
import { offlineDecksPath } from "./navigation";
import { pendingKind } from "./pending-kinds";
import { editableNoteField } from "./pending-kinds/note";
import { trashTargetLabel } from "./pending-kinds/trash";
import { projectPendingSnapshot } from "./pending-overlay";
import { type OfflineReplicaView, type OfflineResolution, resolveOfflineChange } from "./replica";
import { syncOfflineCollection } from "./replica-sync";
import { describeStudySettingsChange, instanceStudySettings } from "./study-settings";
import {
  type SettingsNameLookup,
  StudySettingsValues,
  settingsNames,
} from "./study-settings-values";
import { dependencyReceipts, type OfflinePendingChange, pendingChangeLabel } from "./sync-ledger";

export function OfflineSyncSummary({ replica }: { readonly replica: OfflineReplicaView }) {
  const { pending, verified, needsReseed } = replica.sync;
  const currentVerified = verified.filter(({ previousHistory }) => !previousHistory).length;
  return (
    <div className="space-y-2 text-sm">
      <p role="status">
        {pending.length ? `Saved on device · ${pending.length} not yet verified on Instance. ` : ""}
        {currentVerified ? `${currentVerified} verified on Instance.` : ""}
      </p>
      {needsReseed ? (
        <p role="alert">
          The offline Collection needs a fresh snapshot. Close any offline Note editors, then
          reconnect and refresh it from Sync Hub. Your Pending Changes remain on this device.
        </p>
      ) : null}
    </div>
  );
}

export function SessionExpiryNotice() {
  return (
    <div role="status" className="rounded-lg border border-border bg-card p-3 text-sm">
      Your session expired. Sync is paused; you can keep working offline.{" "}
      <a href="/sign-in" target="_blank" rel="noopener noreferrer" className="underline">
        Sign in as the same User
      </a>
      {" · "}
      <a href={offlineDecksPath} className="underline">
        Open offline Decks
      </a>
    </div>
  );
}

export function OfflineUrgentBanner({
  children,
  unsaved,
}: {
  readonly children: ReactNode;
  readonly unsaved?: string;
}) {
  return (
    <div role="alert" className="rounded-lg border border-destructive bg-card p-3 text-sm">
      <p>{unsaved ? `Unsaved edit. ${unsaved}` : "Pending Changes need resolution."}</p>
      {children}
    </div>
  );
}

function NoteContent({
  noteTypeName,
  fields,
  tags,
}: Pick<Note, "fields" | "tags"> & { readonly noteTypeName?: string }) {
  return (
    <dl>
      {noteTypeName ? (
        <div>
          <dt>Note Type</dt>
          <dd>{noteTypeName}</dd>
        </div>
      ) : null}
      {Object.entries(fields).map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
      <div>
        <dt>Tags</dt>
        <dd>{tags.join(", ") || "No Tags"}</dd>
      </div>
    </dl>
  );
}

const trashAttempts = {
  trash_card: "Move this Card to Trash.",
  trash_deck: "Move this Deck, its subdecks, and their Cards to Trash.",
  restore_note: "Restore this Note and its Cards from Trash.",
  restore_card: "Restore this Card from Trash.",
  restore_deck: "Restore this Deck, its subdecks, and their Cards from Trash.",
} satisfies Record<OfflineTrashChange["kind"], string>;

function TrashInstanceState({
  change,
  snapshot,
}: {
  readonly change: OfflineTrashChange;
  readonly snapshot: CollectionSnapshot;
}) {
  const label = trashTargetLabel[change.kind];
  const rows: readonly { readonly id: string; readonly trashedAt: number | null }[] = {
    Card: snapshot.cards,
    Deck: snapshot.decks,
    Note: snapshot.notes,
  }[label];
  const row = rows.find(({ id }) => id === change.id);
  if (!row) return <p>This {label} was permanently deleted. It will not be recreated.</p>;
  return (
    <p>{row.trashedAt === null ? `This ${label} is active.` : `This ${label} is in Trash.`}</p>
  );
}

function AttemptedChange({
  edit,
  deckPaths,
  nameOf,
}: {
  readonly edit: SupportedPendingChange;
  readonly deckPaths?: ReadonlyMap<string, string>;
  readonly nameOf?: SettingsNameLookup;
}) {
  if (!isSupportedPendingChange(edit)) return null;
  switch (edit.version) {
    case OFFLINE_STUDY_SETTINGS_VERSION:
      return (
        <StudySettingsValues
          rows={describeStudySettingsChange(edit.command.payload.change)}
          nameOf={nameOf}
        />
      );
    case OFFLINE_TRASH_VERSION:
      return <p>{trashAttempts[edit.command.payload.change.kind]}</p>;
    case OFFLINE_DECK_CHANGE_VERSION:
      return <DeckChangeAttempt payload={edit.command.payload} deckPaths={deckPaths} />;
    case OFFLINE_MEDIA_UPLOAD_VERSION: {
      const { originalFilename, mimeType, byteSize } = edit.command.payload;
      return (
        <p>
          {originalFilename} · {mimeType} · {byteSize.toLocaleString()} bytes, saved on this device
          until the Instance verifies the upload.
        </p>
      );
    }
    case OFFLINE_REVIEW_UNDO_VERSION:
      return <p>Undo Review {edit.command.payload.reviewId}.</p>;
    case OFFLINE_RATING_VERSION: {
      const { reviewedAt, studyDay } = edit.command.payload;
      return (
        <p>
          Answered {new Date(reviewedAt).toLocaleString()} · Study Day {studyDay}
        </p>
      );
    }
    case OFFLINE_NOTE_EDIT_VERSION:
      return (
        <p>
          {edit.command.payload.fieldName}: {edit.command.payload.value}
        </p>
      );
    case OFFLINE_NOTE_AUTHOR_VERSION: {
      const { fields, tags, noteTypeName, cards, transitions } = edit.command.payload;
      const orphans = transitions.filter(
        ({ trashed, trashReason }) => trashed && trashReason === "orphan",
      ).length;
      return (
        <>
          <NoteContent fields={fields} tags={tags} noteTypeName={noteTypeName} />
          <p>
            Planned Card changes: {cards.length} new, {orphans} Orphaned.
          </p>
        </>
      );
    }
    case OFFLINE_NOTE_CHANGE_VERSION: {
      const { change } = edit.command.payload;
      switch (change.kind) {
        case "field":
          return (
            <p>
              {change.fieldName}: {change.value}
            </p>
          );
        case "tags":
          return (
            <p>
              Add: {change.add.join(", ") || "None"} · Remove: {change.remove.join(", ") || "None"}
            </p>
          );
        case "trash":
          return <p>Move this Note and its Cards to Trash.</p>;
        default: {
          const exhaustive: never = change;
          return exhaustive;
        }
      }
    }
    default: {
      const exhaustive: never = edit;
      return exhaustive;
    }
  }
}

function hasProposedMerge({ edit, original }: OfflinePendingChange): boolean {
  if (
    !isSupportedPendingNoteChange(edit) ||
    edit.version !== OFFLINE_NOTE_CHANGE_VERSION ||
    !isSupportedPendingNoteChange(original) ||
    original.version !== OFFLINE_NOTE_CHANGE_VERSION
  )
    return false;
  const before = original.command.payload.change;
  const after = edit.command.payload.change;
  return before.kind === "field" && after.kind === "field" && before.value !== after.value;
}

export function PendingChangeAttempt({
  entry,
  deckPaths,
  nameOf,
}: {
  readonly entry: OfflinePendingChange;
  readonly deckPaths?: ReadonlyMap<string, string>;
  readonly nameOf?: SettingsNameLookup;
}) {
  return (
    <>
      <AttemptedChange edit={entry.original ?? entry.edit} deckPaths={deckPaths} nameOf={nameOf} />
      {hasProposedMerge(entry) ? (
        <>
          <h5 className="font-medium">Proposed merged edit</h5>
          <AttemptedChange edit={entry.edit} />
        </>
      ) : null}
    </>
  );
}

function InstanceValue({
  entry,
  note,
  noteTypeName,
  snapshot,
}: {
  readonly entry: OfflinePendingChange;
  readonly note?: Note;
  readonly noteTypeName?: string;
  readonly snapshot: CollectionSnapshot;
}) {
  const { edit } = entry;
  switch (edit.version) {
    case OFFLINE_STUDY_SETTINGS_VERSION: {
      const rows = instanceStudySettings(snapshot, edit.command.payload.change);
      return rows ? (
        <StudySettingsValues rows={rows} nameOf={settingsNames(snapshot)} />
      ) : (
        <p>This Deck or Deck Preset is no longer available.</p>
      );
    }
    case OFFLINE_TRASH_VERSION:
      return <TrashInstanceState change={edit.command.payload.change} snapshot={snapshot} />;
    case OFFLINE_DECK_CHANGE_VERSION:
      return <DeckInstanceValue payload={edit.command.payload} canonical={snapshot} />;
    case OFFLINE_RATING_VERSION:
      return <p>This rating was not verified. Dismiss it before starting a fresh Review.</p>;
    case OFFLINE_REVIEW_UNDO_VERSION:
      return (
        <p>The Instance kept its current Scheduling State. Dismiss Undo to keep that state.</p>
      );
    case OFFLINE_MEDIA_UPLOAD_VERSION:
      return <p>This file is not on the Instance.</p>;
    case OFFLINE_NOTE_EDIT_VERSION:
    case OFFLINE_NOTE_CHANGE_VERSION:
    case OFFLINE_NOTE_AUTHOR_VERSION:
      return <InstanceNoteValue edit={edit} note={note} noteTypeName={noteTypeName} />;
    default: {
      const exhaustive: never = edit;
      return exhaustive;
    }
  }
}

function InstanceNoteValue({
  edit,
  note,
  noteTypeName,
}: {
  readonly edit: SupportedPendingNoteChange;
  readonly note?: Note;
  readonly noteTypeName?: string;
}) {
  if (!note || note.trashedAt !== null)
    return <p>This Note was deleted or is no longer available.</p>;
  switch (edit.version) {
    case OFFLINE_NOTE_AUTHOR_VERSION:
      return <NoteContent fields={note.fields} tags={note.tags} noteTypeName={noteTypeName} />;
    case OFFLINE_NOTE_EDIT_VERSION:
      return (
        <p>{note.fields[edit.command.payload.fieldName] ?? "This field is no longer available."}</p>
      );
    case OFFLINE_NOTE_CHANGE_VERSION: {
      const { change } = edit.command.payload;
      switch (change.kind) {
        case "field":
          return <p>{note.fields[change.fieldName] ?? "This field is no longer available."}</p>;
        case "tags":
          return <p>{note.tags.join(", ") || "No Tags"}</p>;
        case "trash":
          return <NoteContent fields={note.fields} tags={note.tags} />;
        default: {
          const exhaustive: never = change;
          return exhaustive;
        }
      }
    }
    default: {
      const exhaustive: never = edit;
      return exhaustive;
    }
  }
}

/** Whether "Apply mine" can rewrite this rejected change against the current Instance value. */
function canApplyMine(
  snapshot: CollectionSnapshot,
  edit: SupportedPendingChange,
  note: Note | undefined,
  fieldName: string | undefined,
): boolean {
  switch (edit.version) {
    case OFFLINE_DECK_CHANGE_VERSION: {
      const { id, change } = edit.command.payload;
      return resolvedDeckChange(snapshot, id, change) !== null;
    }
    case OFFLINE_STUDY_SETTINGS_VERSION:
      return true;
    case OFFLINE_NOTE_CHANGE_VERSION:
      return Boolean(
        note &&
          note.trashedAt === null &&
          (fieldName === undefined || editableNoteField(snapshot, note, fieldName) !== undefined),
      );
    case OFFLINE_NOTE_EDIT_VERSION:
    case OFFLINE_NOTE_AUTHOR_VERSION:
    case OFFLINE_RATING_VERSION:
    case OFFLINE_REVIEW_UNDO_VERSION:
    case OFFLINE_TRASH_VERSION:
    case OFFLINE_MEDIA_UPLOAD_VERSION:
      return false;
    default: {
      const exhaustive: never = edit;
      return exhaustive;
    }
  }
}

function ChangeActions({
  replica,
  entry,
  note,
  online,
  onResolve,
}: {
  readonly replica: OfflineReplicaView;
  readonly entry: OfflinePendingChange;
  readonly note?: Note;
  readonly online: boolean;
  readonly onResolve: (entry: OfflinePendingChange, choice: OfflineResolution) => Promise<void>;
}) {
  const field =
    isSupportedPendingNoteChange(entry.edit) &&
    entry.edit.version === OFFLINE_NOTE_CHANGE_VERSION &&
    entry.edit.command.payload.change.kind === "field"
      ? entry.edit.command.payload.change
      : null;
  const [merged, setMerged] = useState(field?.value ?? "");
  const [busy, setBusy] = useState(false);
  const input = useId();
  const { edit } = entry;
  const canWrite =
    online &&
    replica.writesAllowed &&
    !replica.sync.needsReseed &&
    entry.problem?.kind === "conflict" &&
    (entry.problem.revision ?? Infinity) <= replica.snapshot.cursor.revision &&
    canApplyMine(replica.snapshot, edit, note, field?.fieldName);

  async function choose(choice: OfflineResolution) {
    setBusy(true);
    try {
      await onResolve(entry, choice);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          className="min-h-11 underline"
          disabled={busy}
          onClick={() => void choose({ kind: "keep" })}
        >
          {(isSupportedPendingChange(entry.edit) && pendingKind(entry.edit).dismissLabel) ||
            (entry.problem?.kind === "conflict" ? "Keep Instance" : "Discard this change")}
        </button>
        {canWrite ? (
          <button
            type="button"
            className="min-h-11 underline"
            disabled={busy}
            data-sync-online-action
            onClick={() => void choose({ kind: "apply" })}
          >
            Apply mine
          </button>
        ) : null}
      </div>
      {canWrite && field ? (
        <form
          data-sync-online-action
          className="space-y-1"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) void choose({ kind: "merge", value: merged });
          }}
        >
          <label htmlFor={input} className="block">
            Merged edit
          </label>
          <textarea
            id={input}
            value={merged}
            maxLength={MAX_OFFLINE_NOTE_FIELD_LENGTH}
            onChange={(event) => setMerged(event.currentTarget.value)}
            className="block w-full rounded-md border border-border px-3 py-2"
          />
          <button type="submit" className="min-h-11 underline" disabled={busy}>
            Apply merged edit
          </button>
        </form>
      ) : null}
    </div>
  );
}

export function OfflineSyncLedger({
  replica,
  online,
}: {
  readonly replica: OfflineReplicaView;
  readonly online: boolean;
}) {
  const { sync, snapshot } = replica;
  const { pending, verified } = sync;
  const conflicts = pending.filter(({ problem }) => problem?.kind === "conflict");
  const other = pending.filter(({ problem }) => problem?.kind !== "conflict");
  const heading = useRef<HTMLHeadingElement>(null);
  const [error, setError] = useState(false);
  const prefix = useId();
  // Name Decks created on this device as well as canonical ones.
  const deckPaths = useMemo(
    () =>
      new Map([
        ...deckPathLookup(projectPendingSnapshot(snapshot, sync).decks),
        ...deckPathLookup(snapshot.decks),
      ]),
    [snapshot, sync],
  );

  async function resolve(entry: OfflinePendingChange, choice: OfflineResolution) {
    setError(false);
    try {
      if (!(await resolveOfflineChange(replica, entry, choice))) {
        setError(true);
        return;
      }
      // The acted-on control may disappear. Give keyboard users a stable restart point.
      heading.current?.focus();
      if (online && choice.kind !== "keep")
        await syncOfflineCollection(snapshot.collection.userId, { afterCurrent: true });
    } catch {
      setError(true);
    }
  }

  return (
    <section className="space-y-4 max-w-xl" aria-labelledby={`${prefix}-ledger`}>
      <h2 ref={heading} tabIndex={-1} id={`${prefix}-ledger`} className="font-semibold">
        Sync ledger
      </h2>
      <OfflineSyncSummary replica={replica} />
      {error ? (
        <p role="alert">The resolution was not saved. Check the current change and try again.</p>
      ) : null}
      <section aria-labelledby={`${prefix}-conflicts`} className="space-y-2">
        <h3 id={`${prefix}-conflicts`} className="font-semibold">
          Needs resolution
        </h3>
        {conflicts.length ? (
          <ul className="space-y-2">
            {conflicts.map((entry) => {
              const edit = entry.edit;
              const noteId = isSupportedPendingNoteChange(edit)
                ? edit.command.payload.id
                : undefined;
              const note = snapshot.notes.find(({ id }) => id === noteId);
              const current =
                (entry.problem?.revision ?? Infinity) <= snapshot.cursor.revision &&
                !sync.needsReseed;
              return (
                <li
                  key={entry.id}
                  className="space-y-2 rounded-lg border border-border p-3 whitespace-pre-wrap break-words"
                >
                  <h4 className="font-medium">
                    {pendingChangeLabel(entry.edit)}
                    {noteId ? ` · ${note?.sortFieldNormalized || noteId}` : null}
                  </h4>
                  <p role={entry.problem?.rejectedResolution ? "alert" : undefined}>
                    {entry.problem?.message}
                  </p>
                  <h5 className="font-medium">Your change</h5>
                  <PendingChangeAttempt
                    entry={entry}
                    deckPaths={deckPaths}
                    nameOf={settingsNames(snapshot)}
                  />
                  <h5 className="font-medium">On the Instance</h5>
                  {current ? (
                    <InstanceValue
                      entry={entry}
                      snapshot={snapshot}
                      note={note}
                      noteTypeName={
                        snapshot.noteTypes.find(({ id }) => id === note?.noteTypeId)?.name
                      }
                    />
                  ) : (
                    <p>Reconnect and sync to see the current Instance value.</p>
                  )}
                  {entry.edit.version === OFFLINE_NOTE_AUTHOR_VERSION ? (
                    <p>
                      To try again, copy your attempted values and make a new edit using the current
                      Note Type and Cards.
                    </p>
                  ) : null}
                  <ChangeActions
                    replica={replica}
                    entry={entry}
                    note={note}
                    online={online}
                    onResolve={resolve}
                  />
                </li>
              );
            })}
          </ul>
        ) : (
          <p>No conflicts</p>
        )}
      </section>
      <section aria-labelledby={`${prefix}-queued`} className="space-y-2">
        <h3 id={`${prefix}-queued`} className="font-semibold">
          Held / Queued on device
        </h3>
        {other.length ? (
          <ul className="space-y-2">
            {other.map((entry) => {
              const blocked = dependencyReceipts(sync, entry) === null;
              const prerequisiteDiscarded =
                blocked &&
                entry.requires.some(
                  (id) =>
                    !pending.some((change) => change.id === id) &&
                    !verified.some((change) => change.id === id && change.releasesDependents),
                );
              return (
                <li
                  key={entry.id}
                  className="rounded-lg border border-border p-3 whitespace-pre-wrap break-words"
                >
                  <h4 className="font-medium">{pendingChangeLabel(entry.edit)}</h4>
                  <p>
                    {entry.problem?.message ??
                      (prerequisiteDiscarded
                        ? "The required result was not applied. This change will not replay."
                        : blocked
                          ? "Waiting for a required Pending Change to be verified."
                          : "Queued on device.")}
                  </p>
                  <PendingChangeAttempt
                    entry={entry}
                    deckPaths={deckPaths}
                    nameOf={settingsNames(snapshot)}
                  />
                  {entry.problem || blocked ? (
                    <ChangeActions
                      replica={replica}
                      entry={entry}
                      online={online}
                      onResolve={resolve}
                    />
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <p>No held or queued changes</p>
        )}
      </section>
      <section aria-labelledby={`${prefix}-verified`}>
        <h3 id={`${prefix}-verified`} className="font-semibold">
          Verified on Instance
        </h3>
        {verified.length ? (
          <ul className="list-disc ps-5">
            {verified.map(({ label, id, previousHistory, receipt }) => (
              <li key={id}>
                {label}
                {previousHistory ? " (previous Instance history)" : ""}
                {receipt.reviewDue ? (
                  <span className="block text-muted-foreground">
                    Instance due:{" "}
                    {receipt.reviewDue.dueDay ??
                      (receipt.reviewDue.dueAt !== null
                        ? new Date(receipt.reviewDue.dueAt).toLocaleString()
                        : "Not scheduled")}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p>No changes verified yet</p>
        )}
      </section>
    </section>
  );
}
