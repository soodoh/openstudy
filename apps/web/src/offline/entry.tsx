import { type Deck, type DeckTreeNode, isOfflineAuthorableNoteType } from "@openstudy/domain";
import { detectBrowserTimezone, type NoteEditorInitialNote, syncHubLabel } from "@openstudy/ui";
import {
  type MouseEvent,
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import { AutomaticTimezoneNotice } from "../components/automatic-timezone-notice";
import {
  type AutomaticTimezoneCheckContext,
  useAutomaticTimezoneSync,
} from "../lib/automatic-timezone";
import { createOfflineBrowser } from "./browse";
import { enqueuePendingChanges } from "./browser-pending-queue";
import { OfflineDeckHierarchyEditor } from "./deck-hierarchy-editor";
import {
  deckMediaBadge,
  deckMediaCount,
  deckMediaSectionId,
  deckMediaSectionPrefix,
} from "./deck-media-display";
import { DeckMediaPanel } from "./deck-media-panel";
import { OfflineCollectionBusyError } from "./editor-lock";
import { readOfflineIdentity } from "./identity";
import { offlineShellPath, requestsOfflineShell, signOutPath } from "./navigation";
import { OfflineNoteAuthorEditor } from "./note-author-editor";
import { OfflineNoteChangeEditor, type OfflineNoteSelection } from "./note-change-editor";
import {
  noteEditorPendingKeys,
  type OfflineNoteEditorCheckpoint,
  planAutomaticTimezone,
} from "./pending-plans";
import {
  displayOfflineSnapshot,
  type OfflineReplicaView,
  removeOfflineCollection,
} from "./replica";
import { syncOfflineCollection } from "./replica-sync";
import { type OfflineSessionStatus, permitsOfflineSync } from "./session";
import { OfflineAccessLocked, SignOutScreen } from "./sign-out";
import { OfflineStats } from "./stats";
import { OfflineStudy } from "./study";
import {
  OfflineDeckPresets,
  OfflineDeckSettings,
  OfflineStudyDaySettings,
} from "./study-settings-pages";
import {
  OfflineSyncLedger,
  OfflineSyncSummary,
  OfflineUrgentBanner,
  SessionExpiryNotice,
} from "./sync-status";
import { enqueueOfflineTrashAction, OfflineTrash } from "./trash";
import { type DeckMediaView, useDeckMedia } from "./use-deck-media";
import { type DeckMediaActions, useDeckMediaActions } from "./use-deck-media-actions";
import { useOfflineReplica } from "./use-offline-replica";
import { useOfflineIdentity, useOfflineSession } from "./use-offline-session";
import "../styles/app.css";

type OfflineBrowser = ReturnType<typeof createOfflineBrowser>;

type FollowLink = (event: MouseEvent<HTMLAnchorElement>) => void;

function DeckLinks({
  nodes,
  follow,
  media,
  onTrash,
}: {
  readonly nodes: readonly DeckTreeNode<Deck>[];
  readonly follow: FollowLink;
  readonly media: DeckMediaView | null;
  readonly onTrash?: (deck: Deck) => void;
}) {
  return (
    <ul className="space-y-2 pl-4">
      {nodes.map(({ deck, children }) => {
        const status = media?.readiness.get(deck.id);
        return (
          <li key={deck.id}>
            <a
              className="underline"
              href={`/app/decks/${encodeURIComponent(deck.id)}`}
              onClick={follow}
            >
              {deck.name}
            </a>
            {status ? (
              <a
                className="ml-2 rounded bg-secondary px-1.5 py-1 text-xs text-secondary-foreground underline"
                href={`/app/sync#${deckMediaSectionId(deck.id)}`}
                onClick={follow}
                aria-label={`${deck.name}: ${deckMediaCount(status)}`}
              >
                {deckMediaBadge(status)}
              </a>
            ) : null}
            {onTrash && !deck.isDefault ? (
              <button
                type="button"
                className="ml-2 text-sm underline"
                aria-label={`Move ${deck.name} to Trash offline`}
                onClick={() => onTrash(deck)}
              >
                Move to Trash
              </button>
            ) : null}
            {children.length ? (
              <DeckLinks nodes={children} follow={follow} media={media} onTrash={onTrash} />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

const pageSize = 50;

function Notes({
  browser,
  deckId,
  replica,
  snapshot,
  onUnsaved,
}: {
  readonly browser: OfflineBrowser;
  readonly deckId?: string;
  readonly replica: OfflineReplicaView;
  readonly snapshot: OfflineReplicaView["snapshot"];
  readonly onUnsaved?: (message: string | null) => void;
}) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(pageSize);
  const [trashError, setTrashError] = useState<string | null>(null);
  // Keep unsaved input mounted even if a pull or Search removes the underlying Note from view.
  const [selection, setSelection] = useState<
    | OfflineNoteSelection
    | {
        kind: "author";
        openedAt: OfflineNoteEditorCheckpoint;
        note?: NoteEditorInitialNote;
      }
    | null
  >(null);
  const searchId = useId();
  const writesAllowed = Boolean(onUnsaved && replica.writesAllowed);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const editingUnavailable = Boolean(replica.sync.needsReseed || selection);
  const openedAt = { generation: replica.generation, cursor: replica.snapshot.cursor };

  function closeEditor() {
    onUnsaved?.(null);
    setSelection(null);
  }
  useLayoutEffect(() => {
    const button = trigger.current;
    if (selection || !button) return;
    trigger.current = null;
    button.focus();
    if (document.activeElement !== button) search.current?.focus();
  }, [selection]);
  const deferredQuery = useDeferredValue(query);
  const result = useMemo(
    () => browser.search(deferredQuery, deckId),
    [browser, deferredQuery, deckId],
  );
  return (
    <section className="space-y-3">
      {selection && onUnsaved ? (
        selection.kind === "author" ? (
          <OfflineNoteAuthorEditor
            snapshot={snapshot}
            deckPaths={browser.deckPaths}
            deckId={deckId}
            openedAt={selection.openedAt}
            initialNote={selection.note}
            onClose={closeEditor}
            onUnsaved={onUnsaved}
          />
        ) : (
          <OfflineNoteChangeEditor
            selection={selection}
            onClose={closeEditor}
            onUnsaved={onUnsaved}
          />
        )
      ) : null}
      {writesAllowed ? (
        <button
          type="button"
          className="underline"
          disabled={editingUnavailable}
          onClick={(event) => {
            trigger.current = event.currentTarget;
            setSelection({ kind: "author", openedAt });
          }}
        >
          Add Note offline
        </button>
      ) : null}
      <label className="block" htmlFor={searchId}>
        Search Notes
      </label>
      <input
        id={searchId}
        ref={search}
        type="search"
        className="w-full rounded-md border border-border bg-card px-3 py-2"
        value={query}
        onChange={(event) => {
          setQuery(event.currentTarget.value);
          setLimit(pageSize);
        }}
      />
      {trashError ? <p role="alert">{trashError}</p> : null}
      {result.ok ? (
        <>
          <p role="status">
            {result.notes.length} {result.notes.length === 1 ? "Note" : "Notes"}
          </p>
          <ul className="space-y-2">
            {result.notes.slice(0, limit).map((note) => (
              <li className="rounded-md border border-border bg-card p-3" key={note.id}>
                <details data-note-id={note.id}>
                  <summary className="cursor-pointer font-medium">{note.title}</summary>
                  <ul aria-label="Cards" className="mt-2 text-sm text-muted-foreground">
                    {note.cards.map(({ id, doc }) => (
                      <li data-card-id={id} key={id}>
                        {doc.templateName} · {doc.deckPath}
                        {writesAllowed ? (
                          <button
                            type="button"
                            className="ml-2 underline"
                            disabled={editingUnavailable}
                            aria-label={`Move Card ${doc.templateName} to Trash offline`}
                            onClick={async () => {
                              setTrashError(
                                await enqueueOfflineTrashAction(replica, [
                                  { kind: "trash_card", id },
                                ]),
                              );
                            }}
                          >
                            Move Card to Trash
                          </button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                  <dl className="mt-2 space-y-2 break-words">
                    {Object.entries(note.fields).map(([name, value]) => (
                      <div key={name}>
                        <dt className="font-medium">{name}</dt>
                        <dd className="whitespace-pre-wrap">{value}</dd>
                        {writesAllowed && Object.hasOwn(note.editableFields, name) ? (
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
                  {writesAllowed ? (
                    <div className="mt-2 flex flex-wrap gap-4 text-sm">
                      {isOfflineAuthorableNoteType(note.typeKind) ? (
                        <button
                          type="button"
                          className="underline"
                          disabled={editingUnavailable}
                          onClick={(event) => {
                            const row = snapshot.notes.find(({ id }) => id === note.id);
                            if (!row) return;
                            trigger.current = event.currentTarget;
                            setSelection({
                              kind: "author",
                              openedAt: {
                                ...openedAt,
                                notePendingKeys: noteEditorPendingKeys(replica.sync, row.id),
                              },
                              note: { ...row, deckId: note.cards[0]?.deckId ?? deckId },
                            });
                          }}
                        >
                          Edit Note offline
                        </button>
                      ) : null}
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
        <ul className="text-destructive-text" role="alert">
          {[...new Set(result.diagnostics)].map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

function readOfflineLocation(focus: boolean) {
  const fragment = window.location.hash.slice(1);
  const path = window.location.pathname.replace(/\/+$/, "");
  const focusFragment =
    fragment === "unsaved-note-change" ||
    (path === "/app/sync" && fragment.startsWith(deckMediaSectionPrefix));
  const search = new URLSearchParams(window.location.search);
  return {
    path,
    studyDeckId: search.get("deckId"),
    includeSuspended: search.get("includeSuspended") === "true",
    focusTarget: focus ? (focusFragment ? fragment : "offline-page-title") : null,
  };
}

function OfflineHeading({ title }: { readonly title: string }) {
  return (
    <h1 id="offline-page-title" tabIndex={-1} className="text-2xl font-semibold">
      {title}
    </h1>
  );
}

function OfflineRoutes({
  replica,
  session,
  mediaActions,
}: {
  readonly replica: OfflineReplicaView;
  readonly session?: OfflineSessionStatus;
  readonly mediaActions: DeckMediaActions;
}) {
  const snapshot = useMemo(() => displayOfflineSnapshot(replica), [replica]);
  const browser = useMemo(() => createOfflineBrowser(snapshot), [snapshot]);
  const [navigation, setNavigation] = useState(() => readOfflineLocation(false));
  const { path, studyDeckId } = navigation;
  const isDecks = path === "" || path === "/app";
  const onStudyRoute = path === "/app/study" && Boolean(studyDeckId);
  const [inactiveStudyDeckId, setInactiveStudyDeckId] = useState<string | null>(null);
  const studySessionActive = onStudyRoute && inactiveStudyDeckId !== studyDeckId;
  const replicaRef = useRef(replica);
  replicaRef.current = replica;

  const handleStudySessionActiveChange = useCallback(
    (active: boolean) => {
      setInactiveStudyDeckId(active ? null : studyDeckId);
    },
    [studyDeckId],
  );

  const checkAutomaticTimezone = useCallback(
    async ({ shouldDefer }: AutomaticTimezoneCheckContext): Promise<string | null> => {
      if (shouldDefer()) return null;
      const current = replicaRef.current;
      if (!current.writesAllowed || current.sync.needsReseed) return null;
      const saved = await enqueuePendingChanges(
        { generation: current.generation },
        planAutomaticTimezone(detectBrowserTimezone()),
      );
      return saved.status === "saved" ? (saved.result.updatedTimezone ?? null) : null;
    },
    [],
  );

  const { notice: timezoneNotice, dismissNotice: dismissTimezoneNotice } = useAutomaticTimezoneSync(
    {
      enabled: replica.writesAllowed && !replica.sync.needsReseed,
      inStudySession: onStudyRoute && studySessionActive,
      onCheck: checkAutomaticTimezone,
    },
  );

  const media = useDeckMedia(isDecks || path === "/app/sync" ? replica : null);
  const studyDeckName = studyDeckId ? browser.deckPaths.get(studyDeckId) : undefined;
  useLayoutEffect(() => {
    if (!navigation.focusTarget) return;
    const target = document.getElementById(navigation.focusTarget);
    target?.focus();
    if (!target || document.activeElement !== target) {
      document.getElementById("offline-page-title")?.focus();
    }
  }, [navigation]);
  const [connected, setConnected] = useState(() => navigator.onLine);
  const [unsaved, setUnsaved] = useState<{ path: string; deckId?: string; message: string } | null>(
    null,
  );
  useEffect(() => {
    const followHistory = () => setNavigation(readOfflineLocation(true));
    const updateConnection = () => {
      const online = navigator.onLine;
      if (!online && document.activeElement?.closest("[data-sync-online-action]")) {
        document.getElementById("offline-page-title")?.focus();
      }
      setConnected(online);
    };
    window.addEventListener("popstate", followHistory);
    window.addEventListener("online", updateConnection);
    window.addEventListener("offline", updateConnection);
    updateConnection();
    return () => {
      window.removeEventListener("popstate", followHistory);
      window.removeEventListener("online", updateConnection);
      window.removeEventListener("offline", updateConnection);
    };
  }, []);
  const deckId = path.startsWith("/app/decks/")
    ? [...browser.deckPaths.keys()].find((id) => path === `/app/decks/${encodeURIComponent(id)}`)
    : undefined;
  const [syncing, setSyncing] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [deckTrashError, setDeckTrashError] = useState<string | null>(null);
  const hasConflicts = replica.sync.pending.some(({ problem }) => problem?.kind === "conflict");
  const count = replica.sync.pending.length;
  const viewingNotes = path === "/app/browser" || Boolean(deckId);
  const editorPath = unsaved?.path ?? path;
  const editorDeck = unsaved ? unsaved.deckId : deckId;

  // Storage failure leaves the editor in memory. Keep that document alive when
  // following app links until the User saves or dismisses the unsaved edit.
  function followOfflineLink(event: MouseEvent<HTMLAnchorElement>) {
    const forced = session === "expired" || requestsOfflineShell(new URL(location.href));
    if (
      (!unsaved && !forced) ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    const { href } = event.currentTarget;
    const next = new URL(forced ? offlineShellPath(href) : href, location.origin);
    if (next.href !== location.href) window.history.pushState(null, "", next);
    setNavigation(readOfflineLocation(true));
  }

  function navigateWithinShell(href: string) {
    const forced = session === "expired" || requestsOfflineShell(new URL(location.href));
    const next = new URL(forced ? offlineShellPath(href) : href, location.origin);
    if (next.href !== location.href) window.history.pushState(null, "", next);
    setNavigation(readOfflineLocation(false));
  }

  async function removeCollection() {
    setRemoveError(null);
    try {
      await removeOfflineCollection();
      window.location.replace("/app/sync");
    } catch (failure) {
      setRemoveError(
        failure instanceof OfflineCollectionBusyError
          ? failure.message
          : "Could not remove the local Collection. Please try again.",
      );
    }
  }

  return (
    <>
      <p role="status" className="text-muted-foreground">
        {replica.writesAllowed ? "Offline Collection" : "Offline · Read-only copy"}
      </p>
      <nav
        aria-label="Offline navigation"
        className="flex flex-wrap items-center gap-x-4 [&_a]:inline-flex [&_a]:min-h-11 [&_a]:min-w-11 [&_a]:items-center [&_a]:underline"
      >
        <a href="/app" onClick={followOfflineLink}>
          Decks
        </a>
        <a href="/app/browser" onClick={followOfflineLink}>
          Browser
        </a>
        <a href="/app/deck-presets" onClick={followOfflineLink}>
          Deck Presets
        </a>
        <a href="/app/settings" onClick={followOfflineLink}>
          Settings
        </a>
        <a href="/app/stats" onClick={followOfflineLink}>
          Stats
        </a>
        <a href="/app/trash" onClick={followOfflineLink}>
          Trash
        </a>
        <a
          href="/app/sync"
          onClick={followOfflineLink}
          aria-label={syncHubLabel(count, hasConflicts)}
        >
          Sync Hub{count ? ` (${count}${hasConflicts ? "!" : ""})` : ""}
        </a>
        {session === "expired" ? <span>Session expired</span> : null}
        {!unsaved ? <a href={signOutPath(offlineShellPath(path || "/app"))}>Sign out</a> : null}
      </nav>
      <AutomaticTimezoneNotice
        notice={timezoneNotice}
        onDismiss={dismissTimezoneNotice}
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2 text-sm"
      />
      {session === "expired" && (isDecks || deckId) ? <SessionExpiryNotice /> : null}
      {path !== "/app/sync" ? <OfflineSyncSummary replica={replica} /> : null}
      {unsaved ? (
        <OfflineUrgentBanner unsaved={unsaved.message}>
          <a
            className="underline"
            href={`${unsaved.path}#unsaved-note-change`}
            onClick={followOfflineLink}
          >
            Return to unsaved edit
          </a>
        </OfflineUrgentBanner>
      ) : null}
      {hasConflicts && (isDecks || deckId) ? (
        <OfflineUrgentBanner>
          <a className="underline" href="/app/sync" onClick={followOfflineLink}>
            Open Sync Hub
          </a>
        </OfflineUrgentBanner>
      ) : null}
      {isDecks ? (
        <>
          <OfflineHeading title="Decks" />
          {deckTrashError ? <p role="alert">{deckTrashError}</p> : null}
          <DeckLinks
            nodes={browser.deckTree}
            follow={followOfflineLink}
            media={media}
            onTrash={
              replica.writesAllowed && !replica.sync.needsReseed
                ? async (deck) =>
                    setDeckTrashError(
                      await enqueueOfflineTrashAction(replica, [
                        { kind: "trash_deck", id: deck.id },
                      ]),
                    )
                : undefined
            }
          />
          {replica.writesAllowed ? (
            <OfflineDeckHierarchyEditor
              replica={replica}
              snapshot={snapshot}
              deckPaths={browser.deckPaths}
            />
          ) : null}
        </>
      ) : path === "/app/trash" ? (
        <OfflineTrash replica={replica} snapshot={snapshot} />
      ) : path === "/app/study" && studyDeckId ? (
        <>
          <OfflineHeading title={studyDeckName ?? "Study Deck"} />
          <a
            className="underline"
            href={offlineShellPath(`/app/decks/${encodeURIComponent(studyDeckId)}`)}
            onClick={followOfflineLink}
          >
            Back to Deck
          </a>
          <OfflineStudy
            key={studyDeckId}
            replica={replica}
            deckId={studyDeckId}
            onSessionActiveChange={handleStudySessionActiveChange}
          />
        </>
      ) : path === "/app/stats" ? (
        <>
          <OfflineHeading title="Stats" />
          <OfflineStats
            replica={replica}
            snapshot={snapshot}
            deckId={studyDeckId ?? undefined}
            includeSuspended={navigation.includeSuspended}
            deckPaths={browser.deckPaths}
            onNavigate={navigateWithinShell}
          />
        </>
      ) : path === "/app/sync" ? (
        <>
          <OfflineHeading title="Sync Hub" />
          {connected ? (
            unsaved ? (
              <a
                className="underline"
                href="/app/sync"
                target="_blank"
                rel="noopener noreferrer"
                data-sync-online-action
              >
                Open online Sync Hub in a new tab
              </a>
            ) : (
              <a className="underline" href="/app/sync" data-sync-online-action>
                Open online Sync Hub
              </a>
            )
          ) : (
            <p>Ready offline. Reconnect to use online Collection features.</p>
          )}
          {permitsOfflineSync(connected, session) ? (
            <button
              className="underline"
              type="button"
              disabled={syncing}
              onClick={async () => {
                setSyncing(true);
                try {
                  await syncOfflineCollection(snapshot.collection.userId, { afterCurrent: true });
                } finally {
                  setSyncing(false);
                }
              }}
            >
              {replica.sync.needsReseed ? "Refresh offline Collection" : "Sync now"}
            </button>
          ) : null}
          {media ? (
            <DeckMediaPanel
              replica={replica}
              media={media}
              online={permitsOfflineSync(connected, session)}
              actions={mediaActions}
            />
          ) : null}
          <OfflineSyncLedger replica={replica} online={permitsOfflineSync(connected, session)} />
          <button
            className="underline"
            type="button"
            disabled={replica.sync.pending.length > 0 || unsaved !== null}
            onClick={() => void removeCollection()}
          >
            Remove offline Collection
          </button>
          {removeError ? <p role="alert">{removeError}</p> : null}
        </>
      ) : path === "/app/deck-presets" ? (
        <OfflineDeckPresets replica={replica} snapshot={snapshot} />
      ) : path === "/app/settings" ? (
        <>
          <OfflineHeading title="Settings" />
          <OfflineStudyDaySettings replica={replica} snapshot={snapshot} />
        </>
      ) : viewingNotes ? (
        editorPath !== path ? (
          <>
            <OfflineHeading title={(deckId && browser.deckPaths.get(deckId)) || "Browser"} />
            <Notes
              key={path}
              browser={browser}
              deckId={deckId}
              replica={replica}
              snapshot={snapshot}
            />
          </>
        ) : null
      ) : (
        <>
          <OfflineHeading title="Page unavailable offline" />
          <p>Browse downloaded Decks and Notes, or reconnect to use this page.</p>
        </>
      )}
      {viewingNotes || unsaved ? (
        <div key={editorPath} hidden={editorPath !== path} className="space-y-4">
          {editorPath === path ? (
            <OfflineHeading
              title={(editorDeck && browser.deckPaths.get(editorDeck)) || "Browser"}
            />
          ) : null}
          {editorDeck && editorPath === path ? (
            <a
              className="underline"
              href={offlineShellPath(`/app/study?deckId=${encodeURIComponent(editorDeck)}`)}
              onClick={followOfflineLink}
            >
              Study Deck offline
            </a>
          ) : null}
          {editorDeck && editorPath === path ? (
            <OfflineDeckSettings replica={replica} snapshot={snapshot} deckId={editorDeck} />
          ) : null}
          <Notes
            browser={browser}
            deckId={editorDeck}
            replica={replica}
            snapshot={snapshot}
            onUnsaved={(message) => {
              setUnsaved(message ? { path: editorPath, deckId: editorDeck, message } : null);
            }}
          />
        </div>
      ) : null}
    </>
  );
}

function OfflineApp() {
  const [owner] = useState(() => readOfflineIdentity().userId);
  const replica = useOfflineReplica(owner);
  const identity = useOfflineIdentity();
  const currentIdentity = owner && identity?.userId === owner ? identity : undefined;
  const session = useOfflineSession(currentIdentity);
  const visibleReplica =
    replica &&
    replica.grant === currentIdentity?.grant &&
    !currentIdentity.signedOut &&
    !currentIdentity.locked
      ? replica
      : null;
  const mediaActions = useDeckMediaActions(visibleReplica);
  if (currentIdentity?.locked) return <OfflineAccessLocked grant={currentIdentity.grant} />;

  return (
    <main className="mx-auto max-w-3xl space-y-4 px-4 py-8">
      <p className="font-semibold">OpenStudy</p>
      {replica === undefined ? (
        <p role="status">Opening offline Collection…</p>
      ) : visibleReplica ? (
        <OfflineRoutes
          key={visibleReplica.generation}
          replica={visibleReplica}
          session={session}
          mediaActions={mediaActions}
        />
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
if (root)
  createRoot(root).render(location.pathname === "/sign-out" ? <SignOutScreen /> : <OfflineApp />);
