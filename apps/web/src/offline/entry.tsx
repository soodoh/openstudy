import type { Deck, DeckTreeNode } from "@openstudy/domain";
import { syncHubLabel } from "@openstudy/ui";
import { useDeferredValue, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { createOfflineBrowser } from "./browse";
import { OfflineNoteChangeEditor, type OfflineNoteSelection } from "./note-change-editor";
import {
  displayOfflineSnapshot,
  type OfflineReplicaView,
  removeOfflineCollection,
} from "./replica";
import { OfflineSyncLedger, OfflineSyncSummary, OfflineUrgentBanner } from "./sync-status";
import { useOfflineReplica } from "./use-offline-replica";
import "../styles/app.css";

type OfflineBrowser = ReturnType<typeof createOfflineBrowser>;

function DeckLinks({ nodes }: { readonly nodes: readonly DeckTreeNode<Deck>[] }) {
  return (
    <ul className="space-y-2 pl-4">
      {nodes.map(({ deck, children }) => (
        <li key={deck.id}>
          <a className="underline" href={`/app/decks/${encodeURIComponent(deck.id)}`}>
            {deck.name}
          </a>
          {children.length ? <DeckLinks nodes={children} /> : null}
        </li>
      ))}
    </ul>
  );
}

const pageSize = 50;

function Notes({
  browser,
  deckId,
  replica,
}: {
  readonly browser: OfflineBrowser;
  readonly deckId?: string;
  readonly replica: OfflineReplicaView;
}) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(pageSize);
  // Keep unsaved input mounted even if a pull or Search removes the underlying Note from view.
  const [selection, setSelection] = useState<OfflineNoteSelection | null>(null);
  const [unsaved, setUnsaved] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const editingUnavailable = Boolean(replica.sync.needsReseed || selection);
  const openedAt = { generation: replica.generation, cursor: replica.snapshot.cursor };

  function closeEditor() {
    setUnsaved(null);
    setSelection(null);
    requestAnimationFrame(() => {
      const button = trigger.current;
      if (button?.isConnected) button.focus();
      else search.current?.focus();
    });
  }
  const deferredQuery = useDeferredValue(query);
  const result = useMemo(
    () => browser.search(deferredQuery, deckId),
    [browser, deferredQuery, deckId],
  );
  return (
    <section className="space-y-3">
      {unsaved ? (
        <OfflineUrgentBanner unsaved={unsaved}>
          <a className="underline" href="#unsaved-note-change">
            Return to unsaved edit
          </a>
        </OfflineUrgentBanner>
      ) : null}
      {selection ? (
        <OfflineNoteChangeEditor
          selection={selection}
          onClose={closeEditor}
          onUnsaved={setUnsaved}
        />
      ) : null}
      <label className="block" htmlFor="offline-query">
        Search Notes
      </label>
      <input
        id="offline-query"
        ref={search}
        type="search"
        className="w-full rounded-md border border-border bg-card px-3 py-2"
        value={query}
        onChange={(event) => {
          setQuery(event.currentTarget.value);
          setLimit(pageSize);
        }}
      />
      {result.ok ? (
        <>
          <p role="status">
            {result.notes.length} {result.notes.length === 1 ? "Note" : "Notes"}
          </p>
          <ul className="space-y-2">
            {result.notes.slice(0, limit).map((note) => (
              <li className="rounded-md border border-border bg-card p-3" key={note.id}>
                <details>
                  <summary className="cursor-pointer font-medium">{note.title}</summary>
                  <dl className="mt-2 space-y-2 break-words">
                    {Object.entries(note.fields).map(([name, value]) => (
                      <div key={name}>
                        <dt className="font-medium">{name}</dt>
                        <dd className="whitespace-pre-wrap">{value}</dd>
                        {replica.writesAllowed && Object.hasOwn(note.editableFields, name) ? (
                          <dd>
                            <button
                              className="text-sm underline"
                              type="button"
                              disabled={editingUnavailable}
                              onClick={(event) => {
                                trigger.current = event.currentTarget;
                                setSelection({
                                  kind: "field",
                                  noteId: note.id,
                                  noteTitle: note.title,
                                  fieldName: name,
                                  initialValue: note.editableFields[name] ?? "",
                                  openedAt,
                                });
                              }}
                            >
                              Edit {name} offline
                            </button>
                          </dd>
                        ) : null}
                      </div>
                    ))}
                    {note.tags.length ? (
                      <div>
                        <dt className="font-medium">Tags</dt>
                        <dd>{note.tags.join(", ")}</dd>
                      </div>
                    ) : null}
                  </dl>
                  {replica.writesAllowed ? (
                    <div className="mt-2 flex flex-wrap gap-4 text-sm">
                      <button
                        type="button"
                        className="underline"
                        disabled={editingUnavailable}
                        onClick={(event) => {
                          trigger.current = event.currentTarget;
                          setSelection({
                            kind: "tags",
                            noteId: note.id,
                            noteTitle: note.title,
                            tags: note.tags,
                            openedAt,
                          });
                        }}
                      >
                        Edit Tags offline
                      </button>
                      <button
                        type="button"
                        className="underline"
                        disabled={editingUnavailable}
                        onClick={(event) => {
                          trigger.current = event.currentTarget;
                          setSelection({
                            kind: "trash",
                            noteId: note.id,
                            noteTitle: note.title,
                            openedAt,
                          });
                        }}
                      >
                        Move Note to Trash offline
                      </button>
                    </div>
                  ) : null}
                </details>
              </li>
            ))}
          </ul>
          {result.notes.length > limit ? (
            <button className="underline" type="button" onClick={() => setLimit(limit + pageSize)}>
              Show more Notes
            </button>
          ) : null}
        </>
      ) : (
        <ul className="text-destructive" role="alert">
          {[...new Set(result.diagnostics)].map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

function OfflineRoutes({ replica }: { readonly replica: OfflineReplicaView }) {
  const browser = useMemo(() => createOfflineBrowser(displayOfflineSnapshot(replica)), [replica]);
  const path = window.location.pathname.replace(/\/+$/, "");
  const deckId = path.startsWith("/app/decks/")
    ? [...browser.deckPaths.keys()].find((id) => path === `/app/decks/${encodeURIComponent(id)}`)
    : undefined;
  const [removeError, setRemoveError] = useState(false);
  const isDecks = path === "" || path === "/app";
  const hasConflicts = replica.sync.pending.some(({ problem }) => problem?.kind === "conflict");
  const count = replica.sync.pending.length;

  async function removeCollection() {
    try {
      await removeOfflineCollection();
      window.location.replace("/app/sync");
    } catch {
      setRemoveError(true);
    }
  }

  return (
    <>
      <p role="status" className="text-muted-foreground">
        {replica.writesAllowed ? "Offline Collection" : "Offline · Read-only copy"}
      </p>
      <nav aria-label="Offline navigation" className="flex gap-4 [&_a]:underline">
        <a href="/app">Decks</a>
        <a href="/app/browser">Browser</a>
        <a href="/app/sync" aria-label={syncHubLabel(count, hasConflicts)}>
          Sync Hub{count ? ` (${count}${hasConflicts ? "!" : ""})` : ""}
        </a>
      </nav>
      {path !== "/app/sync" ? <OfflineSyncSummary replica={replica} /> : null}
      {hasConflicts && (isDecks || deckId) ? (
        <OfflineUrgentBanner>
          <a className="underline" href="/app/sync">
            Open Sync Hub
          </a>
        </OfflineUrgentBanner>
      ) : null}
      {isDecks ? (
        <>
          <h1 className="text-2xl font-semibold">Decks</h1>
          <DeckLinks nodes={browser.deckTree} />
        </>
      ) : path === "/app/browser" || deckId ? (
        <>
          <h1 className="text-2xl font-semibold">
            {deckId ? browser.deckPaths.get(deckId) : "Browser"}
          </h1>
          <Notes browser={browser} deckId={deckId} replica={replica} />
        </>
      ) : path === "/app/sync" ? (
        <>
          <h1 className="text-2xl font-semibold">Sync Hub</h1>
          <p>Ready offline. Reconnect to use online Collection features.</p>
          <OfflineSyncLedger replica={replica} online={false} />
          <button
            className="underline"
            type="button"
            disabled={replica.sync.pending.length > 0}
            onClick={() => void removeCollection()}
          >
            Remove offline Collection
          </button>
          {removeError ? (
            <p role="alert">Could not remove the local Collection. Please try again.</p>
          ) : null}
        </>
      ) : (
        <>
          <h1 className="text-2xl font-semibold">Page unavailable offline</h1>
          <p>Browse downloaded Decks and Notes, or reconnect to use this page.</p>
        </>
      )}
    </>
  );
}

function OfflineApp() {
  const replica = useOfflineReplica();

  return (
    <main className="mx-auto max-w-3xl space-y-4 px-4 py-8">
      <p className="font-semibold">OpenStudy</p>
      {replica === undefined ? (
        <p role="status">Opening offline Collection…</p>
      ) : replica ? (
        <OfflineRoutes replica={replica} />
      ) : (
        <>
          <h1 className="text-2xl font-semibold">Collection unavailable offline</h1>
          <p>
            Connect to your Instance, sign in, and download your Collection on this browser in Sync
            Hub.
          </p>
          <a className="underline" href="/app/sync">
            Retry connection
          </a>
        </>
      )}
    </main>
  );
}

const root = document.getElementById("offline-root");
if (root) createRoot(root).render(<OfflineApp />);
