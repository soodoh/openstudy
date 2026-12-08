import { MAX_OFFLINE_NOTE_FIELD_LENGTH, type Note } from "@openstudy/domain";
import { type ReactNode, useId, useMemo, useRef, useState } from "react";
import { resolveOfflineChange } from "./browser-pending-queue";
import { offlineDecksPath } from "./navigation";
import type { ChangeView } from "./pending-kinds";
import { deckPathLookup } from "./pending-kinds/deck-change";
import { projectPendingSnapshot } from "./pending-overlay";
import {
  describeAttempt,
  describePendingChange,
  type OfflineResolution,
  pendingQueueStatus,
  resolutionOptions,
} from "./pending-resolution";
import type { OfflineReplicaView } from "./replica";
import { syncOfflineCollection } from "./replica-sync";
import {
  type SettingsNameLookup,
  StudySettingsValues,
  settingsNames,
} from "./study-settings-values";
import { type OfflinePendingChange, pendingChangeLabel } from "./sync-ledger";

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

function ChangeViewContent({
  view,
  deckPaths,
  nameOf,
}: {
  readonly view: ChangeView;
  readonly deckPaths?: ReadonlyMap<string, string>;
  readonly nameOf?: SettingsNameLookup;
}) {
  switch (view.shape) {
    case "text":
      return <p>{view.text}</p>;
    case "note":
      return (
        <>
          <NoteContent fields={view.fields} tags={view.tags} noteTypeName={view.noteTypeName} />
          {view.footer ? <p>{view.footer}</p> : null}
        </>
      );
    case "study-settings":
      return <StudySettingsValues rows={view.rows} nameOf={nameOf} />;
    case "deck":
      return <p>{view.text(deckPaths)}</p>;
    default: {
      const exhaustive: never = view;
      return exhaustive;
    }
  }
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
  const { attempt, proposed } = describeAttempt(entry);
  return (
    <>
      {attempt ? <ChangeViewContent view={attempt} deckPaths={deckPaths} nameOf={nameOf} /> : null}
      {proposed ? (
        <>
          <h5 className="font-medium">Proposed merged edit</h5>
          <ChangeViewContent view={proposed} />
        </>
      ) : null}
    </>
  );
}

function ChangeActions({
  replica,
  entry,
  online,
  onResolve,
}: {
  readonly replica: OfflineReplicaView;
  readonly entry: OfflinePendingChange;
  readonly online: boolean;
  readonly onResolve: (entry: OfflinePendingChange, choice: OfflineResolution) => Promise<void>;
}) {
  const { snapshot, sync, writesAllowed } = replica;
  const options = resolutionOptions({ snapshot, ledger: sync, writesAllowed, online }, entry);
  const [merged, setMerged] = useState(options.mergeDraft ?? "");
  const [busy, setBusy] = useState(false);
  const input = useId();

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
        {options.dismiss ? (
          <button
            type="button"
            className="min-h-11 underline"
            disabled={busy}
            onClick={() => void choose({ kind: "keep" })}
          >
            {options.dismiss}
          </button>
        ) : null}
        {options.apply ? (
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
      {options.merge ? (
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

const queueMessages = {
  queued: "Queued on device.",
  waiting: "Waiting for a required Pending Change to be verified.",
  "prerequisite-discarded": "The required result was not applied. This change will not replay.",
} satisfies Record<ReturnType<typeof pendingQueueStatus>, string>;

export function OfflineSyncLedger({
  replica,
  online,
}: {
  readonly replica: OfflineReplicaView;
  readonly online: boolean;
}) {
  const { sync, snapshot, writesAllowed } = replica;
  const { pending, verified } = sync;
  const view = { snapshot, ledger: sync, writesAllowed };
  const nameOf = settingsNames(snapshot);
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
              const { title, instance, hint } = describePendingChange(view, entry);
              return (
                <li
                  key={entry.id}
                  className="space-y-2 rounded-lg border border-border p-3 whitespace-pre-wrap break-words"
                >
                  <h4 className="font-medium">{title}</h4>
                  <p role={entry.problem?.rejectedResolution ? "alert" : undefined}>
                    {entry.problem?.message}
                  </p>
                  <h5 className="font-medium">Your change</h5>
                  <PendingChangeAttempt entry={entry} deckPaths={deckPaths} nameOf={nameOf} />
                  <h5 className="font-medium">On the Instance</h5>
                  {instance ? (
                    <ChangeViewContent view={instance} nameOf={nameOf} />
                  ) : (
                    <p>Reconnect and sync to see the current Instance value.</p>
                  )}
                  {hint ? <p>{hint}</p> : null}
                  <ChangeActions
                    replica={replica}
                    entry={entry}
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
              const status = pendingQueueStatus(sync, entry);
              return (
                <li
                  key={entry.id}
                  className="rounded-lg border border-border p-3 whitespace-pre-wrap break-words"
                >
                  <h4 className="font-medium">{pendingChangeLabel(entry.edit)}</h4>
                  <p>{entry.problem?.message ?? queueMessages[status]}</p>
                  <PendingChangeAttempt entry={entry} deckPaths={deckPaths} nameOf={nameOf} />
                  {entry.problem || status !== "queued" ? (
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
