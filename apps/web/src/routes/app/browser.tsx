import {
  type BrowserCardColumnKey,
  type BrowserMode,
  type BrowserNoteColumnKey,
  type BrowserPreferences,
  type BrowserPreferencesPatch,
  type BrowserSortDirection,
  extractSearchFilterChips,
  parseSearchQuery,
} from "@openstudy/domain";
import {
  type BrowserBulkActionCallbacks,
  type BrowserBulkActionExecutionResult,
  type BrowserChangeNoteTypePreviewResult,
  type BrowserFindReplacePreviewResult,
  type BrowserNoteDetailSnapshot,
  type BrowserNoteTypeOption,
  type BrowserSaveNoteResult,
  Button,
  type CardInfoDetails,
  CollectionBrowser,
  FilteredDeckBuilderDialog,
  type FilteredDeckBuilderSubmitPayload,
  type NoteEditorSubmitPayload,
} from "@openstudy/ui";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCollection } from "../../components/collection-context";
import { createFilteredDeckApi, previewFilteredDeckApi } from "../../lib/filtered-deck-client";
import {
  getHttpErrorStatus,
  isStaleBaseRevisionError,
  isStaleRevisionResponse,
  refreshOnStaleBaseRevision,
  STALE_COLLECTION_MESSAGE,
} from "../../lib/http-error";
import {
  checkCollectionNoteDuplicateApi,
  fetchCollectionNoteDetailApi,
  getCollectionNoteDetailApi,
  NOTE_EDITOR_CUSTOM_FIELD_EDITORS,
  type PatchCollectionNoteResult,
  patchCollectionNoteApi,
  resolveCollectionMediaUrls,
  resolveStaleNoteRefresh,
  uploadCollectionMediaFile,
} from "../../lib/note-editor-client";
import { createOperationId } from "../../lib/operation-id";
import { formatPageTitle } from "../../lib/page-title";
import { getStudyCardInfoApi } from "../../lib/study-client";
import { getCollectionBrowserFn } from "../../server/collection-fns";
import type {
  BrowserBulkActionData,
  CollectionBrowserData,
  CollectionOverviewData,
} from "../../server/runtime-registry";

export const Route = createFileRoute("/app/browser")({
  loader: async () => {
    try {
      const result = await getCollectionBrowserFn({ data: { mode: "cards", query: "" } });
      if (result.status !== "ok") {
        throw redirect({ to: "/sign-in" });
      }
      return { browser: result.browser };
    } catch (error) {
      if (getHttpErrorStatus(error) === 403) {
        throw redirect({ to: "/sign-in" });
      }
      throw error;
    }
  },
  head: () => ({ meta: [{ title: formatPageTitle("Browser") }] }),
  component: BrowserPage,
});

function BrowserPage() {
  const loaderData = Route.useLoaderData();
  const navigate = useNavigate();
  const { overview, setOverview, refreshOverview, openAddNote } = useCollection();

  const [browserData, setBrowserData] = useState<CollectionBrowserData>(loaderData.browser);
  const [mode, setMode] = useState<BrowserMode>(loaderData.browser.mode);
  const [query, setQuery] = useState<string>(loaderData.browser.query);
  const [preferences, setPreferences] = useState<BrowserPreferences>(
    loaderData.browser.preferences,
  );
  const [sortBy, setSortBy] = useState<BrowserCardColumnKey | BrowserNoteColumnKey>(
    loaderData.browser.sortBy,
  );
  const [sortDirection, setSortDirection] = useState<BrowserSortDirection>(
    loaderData.browser.sortDirection,
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [savedFilteredDeckNotice, setSavedFilteredDeckNotice] = useState<{
    readonly filteredDeckId: string;
    readonly name: string;
    readonly pulledCount: number;
  } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const firstRenderRef = useRef(true);

  useEffect(() => {
    setBrowserData(loaderData.browser);
    setPreferences(loaderData.browser.preferences);
    setMode(loaderData.browser.mode);
    setQuery(loaderData.browser.query);
    setSortBy(loaderData.browser.sortBy);
    setSortDirection(loaderData.browser.sortDirection);
    firstRenderRef.current = true;
  }, [loaderData.browser]);

  // Client-side instant syntax diagnostics & bidirectional chips
  const liveParsed = useMemo(() => parseSearchQuery(query), [query]);
  const liveChips = useMemo(() => extractSearchFilterChips(query), [query]);
  const liveValid = liveParsed.diagnostics.length === 0;

  const fetchBrowser = useCallback(
    async (params: {
      readonly mode: BrowserMode;
      readonly query: string;
      readonly sortBy: BrowserCardColumnKey | BrowserNoteColumnKey;
      readonly sortDirection: BrowserSortDirection;
    }) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setLoading(true);
      setError(null);
      try {
        const searchParams = new URLSearchParams({
          mode: params.mode,
          q: params.query,
          sortBy: params.sortBy,
          sortDir: params.sortDirection,
        });
        const response = await fetch(`/api/collection/browser?${searchParams.toString()}`, {
          credentials: "same-origin",
          signal: controller.signal,
        });
        const body = (await response.json().catch(() => null)) as {
          browser?: CollectionBrowserData;
          error?: string;
        } | null;
        if (!response.ok || !body?.browser) {
          throw new Error(body?.error ?? "Could not search Collection.");
        }
        setBrowserData(body.browser);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        setError(err instanceof Error ? err.message : "Could not search Collection.");
      } finally {
        if (abortRef.current === controller) {
          setLoading(false);
        }
      }
    },
    [],
  );

  // Trigger query fetch when query, mode, or sort changes
  useEffect(() => {
    if (firstRenderRef.current) {
      firstRenderRef.current = false;
      return;
    }
    if (!liveValid) {
      abortRef.current?.abort();
      setLoading(false);
      return;
    }
    const timer = setTimeout(() => {
      void fetchBrowser({ mode, query, sortBy, sortDirection });
    }, 120);
    return () => clearTimeout(timer);
  }, [mode, query, sortBy, sortDirection, liveValid, fetchBrowser]);

  // Re-fetch when Collection revision changes externally (e.g., adding a Note from the header modal)
  const lastOverviewRevRef = useRef<number | null>(overview?.collection.revision ?? null);
  useEffect(() => {
    const rev = overview?.collection.revision ?? null;
    if (rev !== null && lastOverviewRevRef.current !== null && rev !== lastOverviewRevRef.current) {
      if (liveValid) {
        void fetchBrowser({ mode, query, sortBy, sortDirection });
      }
    }
    lastOverviewRevRef.current = rev;
  }, [overview?.collection.revision, mode, query, sortBy, sortDirection, liveValid, fetchBrowser]);

  const persistBrowserPreferences = useCallback(
    (patch: BrowserPreferencesPatch) => {
      setPreferences((prev) => ({ ...prev, ...patch }));
      void fetch("/api/collection/preferences", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          uiPreferences: { browser: patch },
          operationId: createOperationId(),
        }),
      })
        .then(async (res) => {
          if (!res.ok) {
            return;
          }
          const body = (await res.json().catch(() => null)) as {
            overview?: CollectionOverviewData;
          } | null;
          if (body?.overview) {
            setOverview(body.overview);
          }
        })
        .catch(() => {
          // Non-blocking preference save; UI state remains responsive
        });
    },
    [setOverview],
  );

  const handleModeChange = useCallback(
    (nextMode: BrowserMode) => {
      setMode(nextMode);
      const nextSortBy = nextMode === "cards" ? preferences.cardsSortBy : preferences.notesSortBy;
      const nextSortDir =
        nextMode === "cards" ? preferences.cardsSortDirection : preferences.notesSortDirection;
      setSortBy(nextSortBy);
      setSortDirection(nextSortDir);
    },
    [preferences],
  );

  const handleSortChange = useCallback(
    (
      nextSortBy: BrowserCardColumnKey | BrowserNoteColumnKey,
      nextSortDirection: BrowserSortDirection,
    ) => {
      setSortBy(nextSortBy);
      setSortDirection(nextSortDirection);
      const patch: BrowserPreferencesPatch =
        mode === "cards"
          ? {
              cardsSortBy: nextSortBy as BrowserCardColumnKey,
              cardsSortDirection: nextSortDirection,
            }
          : {
              notesSortBy: nextSortBy as BrowserNoteColumnKey,
              notesSortDirection: nextSortDirection,
            };
      persistBrowserPreferences(patch);
    },
    [mode, persistBrowserPreferences],
  );

  const handleLoadNoteDetail = useCallback(
    (noteId: string): Promise<BrowserNoteDetailSnapshot> => getCollectionNoteDetailApi(noteId),
    [],
  );

  const handleLoadCardInfo = useCallback(
    (cardId: string): Promise<CardInfoDetails> => getStudyCardInfoApi(cardId),
    [],
  );

  const refreshBrowserAfterStale = useCallback(async () => {
    await Promise.all([
      refreshOverview()
        .then((next) => {
          if (next) {
            lastOverviewRevRef.current = next.collection.revision;
          }
          return next;
        })
        .catch(() => null),
      liveValid ? fetchBrowser({ mode, query, sortBy, sortDirection }) : Promise.resolve(),
    ]);
  }, [refreshOverview, liveValid, fetchBrowser, mode, query, sortBy, sortDirection]);

  const currentBrowserRevision =
    overview?.collection.revision !== undefined
      ? Math.max(overview.collection.revision, browserData.revision)
      : browserData.revision;

  const handleSaveNote = useCallback(
    async (
      noteId: string,
      payload: NoteEditorSubmitPayload,
      baseRevision: number,
      currentDetail: BrowserNoteDetailSnapshot,
    ): Promise<BrowserSaveNoteResult> => {
      let result: PatchCollectionNoteResult;
      try {
        result = await patchCollectionNoteApi({
          noteId,
          fields: payload.fields,
          tags: payload.tags,
          defaultDeckId: payload.deckId,
          confirmOrphanCards: payload.confirmOrphanCards,
          baseRevision,
        });
      } catch (err) {
        if (!isStaleBaseRevisionError(err)) {
          throw err;
        }
        const [detailResult] = await Promise.all([
          fetchCollectionNoteDetailApi(noteId),
          refreshBrowserAfterStale(),
        ]);
        const resolution = resolveStaleNoteRefresh(currentDetail, detailResult);
        if (resolution.status === "refreshed") {
          return {
            status: "conflict",
            message: resolution.message,
            refreshedDetail: resolution.noteDetail,
          };
        }
        return {
          status: "conflict",
          message: resolution.message,
        };
      }

      if (result.status === "orphan_confirmation_required") {
        return result;
      }

      if (result.overview) {
        lastOverviewRevRef.current = result.overview.collection.revision;
        setOverview(result.overview);
      }

      if (liveValid) {
        void fetchBrowser({ mode, query, sortBy, sortDirection });
      }

      return {
        status: "saved",
        noteId: result.noteId,
        cardCount: result.noteDetail?.cards.filter((c) => c.trashedAt === null).length ?? 0,
        updatedDetail: result.noteDetail,
      };
    },
    [
      refreshBrowserAfterStale,
      setOverview,
      liveValid,
      fetchBrowser,
      mode,
      query,
      sortBy,
      sortDirection,
    ],
  );

  const deckOptions = useMemo(() => {
    if (overview?.decks && overview.decks.length > 0) {
      return overview.decks.map((d) => ({ id: d.id, name: d.name, path: d.path }));
    }
    return browserData.facets.decks.map((d) => ({ id: d.id, name: d.name, path: d.path }));
  }, [overview?.decks, browserData.facets.decks]);

  const existingTags = useMemo(() => {
    if (overview?.tags) {
      return overview.tags;
    }
    const collected: string[] = [];
    const walk = (nodes: CollectionBrowserData["facets"]["tags"]) => {
      for (const node of nodes) {
        collected.push(node.fullTag);
        walk(node.children);
      }
    };
    walk(browserData.facets.tags);
    return collected;
  }, [overview?.tags, browserData.facets.tags]);

  const noteTypeOptions = useMemo<readonly BrowserNoteTypeOption[]>(() => {
    if (!overview?.noteTypes) {
      return [];
    }
    return overview.noteTypes.map((nt) => ({
      id: nt.id,
      name: nt.name,
      kind: nt.kind,
      fields: nt.fields,
      cardTemplates: nt.cardTemplates.map((tpl) => ({
        id: tpl.id,
        name: tpl.name,
        ordinal: tpl.ordinal,
      })),
    }));
  }, [overview?.noteTypes]);

  const executeBulkRequest = useCallback(
    async (payload: Record<string, unknown>): Promise<BrowserBulkActionExecutionResult> => {
      const response = await fetch("/api/collection/browser/bulk", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          ...payload,
          operationId: createOperationId(),
          baseRevision: currentBrowserRevision,
        }),
      });
      const body = (await response.json().catch(() => null)) as {
        result?: BrowserBulkActionData;
        overview?: CollectionOverviewData;
        code?: string;
        error?: string;
      } | null;

      if (!response.ok || !body?.result) {
        if (isStaleRevisionResponse(response, body)) {
          await refreshBrowserAfterStale();
          throw new Error(STALE_COLLECTION_MESSAGE);
        }
        throw new Error(body?.error ?? "Bulk action failed.");
      }

      if (body.overview) {
        lastOverviewRevRef.current = body.overview.collection.revision;
        setOverview(body.overview);
      }

      if (liveValid) {
        await fetchBrowser({ mode, query, sortBy, sortDirection });
      }

      return { summary: body.result.summary };
    },
    [
      currentBrowserRevision,
      refreshBrowserAfterStale,
      setOverview,
      liveValid,
      fetchBrowser,
      mode,
      query,
      sortBy,
      sortDirection,
    ],
  );

  const bulkActionsCallbacks = useMemo<BrowserBulkActionCallbacks>(
    () => ({
      noteTypes: noteTypeOptions,
      onChangeHomeDeck: (input) =>
        executeBulkRequest({
          action: "change_home_deck",
          mode: input.mode,
          ids: input.ids,
          targetDeckId: input.targetDeckId,
        }),
      onSetCardState: (input) =>
        executeBulkRequest({
          action: "set_card_state",
          cardIds: input.cardIds,
          stateAction: input.stateAction,
        }),
      onSetDueDate: (input) =>
        executeBulkRequest({
          action: "set_due_date",
          cardIds: input.cardIds,
          minOffsetDays: input.minOffsetDays,
          maxOffsetDays: input.maxOffsetDays,
          updateInterval: input.updateInterval,
        }),
      onResetCards: (input) =>
        executeBulkRequest({
          action: "reset_cards",
          cardIds: input.cardIds,
          restoreNewPosition: input.restoreNewPosition,
          resetCounts: input.resetCounts,
        }),
      onUpdateTags: (input) =>
        executeBulkRequest({
          action: "update_tags",
          mode: input.mode,
          ids: input.ids,
          addTags: input.addTags,
          removeTags: input.removeTags,
        }),
      onTrashNotes: (input) =>
        executeBulkRequest({
          action: "trash_notes",
          mode: input.mode,
          ids: input.ids,
        }),
      onPreviewChangeNoteType: async (input): Promise<BrowserChangeNoteTypePreviewResult> => {
        const response = await fetch("/api/collection/browser/change-note-type-preview", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify(input),
        });
        const body = (await response.json().catch(() => null)) as {
          preview?: BrowserChangeNoteTypePreviewResult;
          error?: string;
        } | null;
        if (!response.ok || !body?.preview) {
          throw new Error(body?.error ?? "Could not preview Note Type change.");
        }
        return body.preview;
      },
      onChangeNoteType: (input) =>
        executeBulkRequest({
          action: "change_note_type",
          noteIds: input.noteIds,
          targetNoteTypeId: input.targetNoteTypeId,
          fieldMapping: input.fieldMapping,
          templateMapping: input.templateMapping,
          confirmOrphanCards: input.confirmOrphanCards,
        }),
      onPreviewFindReplace: async (input): Promise<BrowserFindReplacePreviewResult> => {
        const response = await fetch("/api/collection/browser/find-replace-preview", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify(input),
        });
        const body = (await response.json().catch(() => null)) as {
          preview?: BrowserFindReplacePreviewResult;
          error?: string;
        } | null;
        if (!response.ok || !body?.preview) {
          throw new Error(body?.error ?? "Could not preview Find & Replace.");
        }
        return body.preview;
      },
      onFindReplace: (input) =>
        executeBulkRequest({
          action: "find_replace",
          noteIds: input.noteIds,
          find: input.find,
          replace: input.replace,
          fieldName: input.fieldName,
          useRegex: input.useRegex,
          caseSensitive: input.caseSensitive,
          confirmOrphanCards: input.confirmOrphanCards,
        }),
    }),
    [noteTypeOptions, executeBulkRequest],
  );

  const inspectorCallbacks = useMemo(
    () => ({
      decks: deckOptions,
      existingTags,
      customFieldEditors: NOTE_EDITOR_CUSTOM_FIELD_EDITORS,
      onLoadNoteDetail: handleLoadNoteDetail,
      onLoadCardInfo: handleLoadCardInfo,
      onSaveNote: handleSaveNote,
      onCheckDuplicate: checkCollectionNoteDuplicateApi,
      onUploadMedia: uploadCollectionMediaFile,
      onResolveMediaUrls: resolveCollectionMediaUrls,
    }),
    [deckOptions, existingTags, handleLoadNoteDetail, handleLoadCardInfo, handleSaveNote],
  );

  const handleCreateFilteredDeckFromBrowser = useCallback(
    async (payload: FilteredDeckBuilderSubmitPayload) => {
      const res = await refreshOnStaleBaseRevision(
        () =>
          createFilteredDeckApi({
            name: payload.name,
            filters: payload.filters,
            reschedule: payload.reschedule,
            cramDelays: payload.cramDelays,
            buildNow: true,
            baseRevision: currentBrowserRevision,
          }),
        refreshBrowserAfterStale,
      );
      if (res.overview) {
        lastOverviewRevRef.current = res.overview.collection.revision;
        setOverview(res.overview);
      }
      setSavedFilteredDeckNotice({
        filteredDeckId: res.filteredDeckId,
        name: payload.name,
        pulledCount: res.pulledCount,
      });
      if (liveValid) {
        void fetchBrowser({ mode, query, sortBy, sortDirection });
      }
    },
    [
      currentBrowserRevision,
      refreshBrowserAfterStale,
      setOverview,
      liveValid,
      fetchBrowser,
      mode,
      query,
      sortBy,
      sortDirection,
    ],
  );

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Browser</h1>
          <p className="text-xs text-muted-foreground">
            Search, filter, and inspect Cards and Notes across your Collection.
          </p>
        </div>
      </div>

      {savedFilteredDeckNotice ? (
        <div
          role="status"
          data-testid="browser-saved-filtered-deck-banner"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 text-sm"
        >
          <span>
            Created Filtered Deck <strong>{savedFilteredDeckNotice.name}</strong> (
            {savedFilteredDeckNotice.pulledCount}{" "}
            {savedFilteredDeckNotice.pulledCount === 1 ? "Card" : "Cards"}).
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              data-testid="browser-study-saved-filtered-deck"
              onClick={() =>
                void navigate({
                  to: "/app/study",
                  search: { filteredDeckId: savedFilteredDeckNotice.filteredDeckId },
                })
              }
            >
              Study now
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setSavedFilteredDeckNotice(null)}
            >
              Dismiss
            </Button>
          </div>
        </div>
      ) : null}

      <CollectionBrowser
        mode={mode}
        query={query}
        studyDay={browserData.studyDay}
        valid={liveValid}
        diagnostics={liveParsed.diagnostics}
        chips={liveChips}
        sortBy={sortBy}
        sortDirection={sortDirection}
        preferences={preferences}
        totalActiveCards={browserData.totalActiveCards}
        totalActiveNotes={browserData.totalActiveNotes}
        totalMatched={liveValid ? browserData.totalMatched : 0}
        cards={liveValid ? browserData.cards : []}
        notes={liveValid ? browserData.notes : []}
        facets={browserData.facets}
        loading={loading}
        error={error}
        trashHref="/app/trash"
        onNavigateTrash={() => void navigate({ to: "/app/trash" })}
        onAddNote={() => openAddNote()}
        onModeChange={handleModeChange}
        onQueryChange={setQuery}
        onSortChange={handleSortChange}
        onPreferencesChange={persistBrowserPreferences}
        onSaveAsFilteredDeck={() => setBuilderOpen(true)}
        inspector={inspectorCallbacks}
        bulkActions={bulkActionsCallbacks}
      />

      <FilteredDeckBuilderDialog
        open={builderOpen}
        mode="create"
        initialSearch={query}
        onPreview={previewFilteredDeckApi}
        onSubmit={handleCreateFilteredDeckFromBrowser}
        onClose={() => setBuilderOpen(false)}
      />
    </section>
  );
}
