import {
  type CommandPaletteItem,
  type NoteComposerSubmitPayload,
  type NoteComposerSubmitResult,
  StandardNoteComposer,
  useModalFocusTrap,
} from "@openstudy/ui";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  checkCollectionNoteDuplicateApi,
  NOTE_EDITOR_CUSTOM_FIELD_EDITORS,
  resolveCollectionMediaUrls,
  uploadCollectionMediaFile,
} from "../lib/note-editor-client";
import { createOperationId } from "../lib/operation-id";
import type { CollectionOverviewData, CreateStandardNoteData } from "../server/runtime-registry";

export interface OpenAddNoteOptions {
  readonly deckId?: string;
  readonly noteTypeId?: string;
}

export interface CollectionContextValue {
  readonly overview: CollectionOverviewData | null;
  readonly setOverview: (overview: CollectionOverviewData) => void;
  readonly refreshOverview: () => Promise<CollectionOverviewData | null>;
  readonly openAddNote: (options?: OpenAddNoteOptions) => void;
  readonly distractionFree: boolean | null;
  readonly setDistractionFree: (active: boolean | null) => void;
  readonly contextualPaletteActions: readonly CommandPaletteItem[];
  readonly setContextualPaletteActions: (actions: readonly CommandPaletteItem[]) => void;
}

const CollectionContext = createContext<CollectionContextValue | null>(null);

export function useCollection(): CollectionContextValue {
  const ctx = useContext(CollectionContext);
  if (!ctx) {
    throw new Error("useCollection must be used within CollectionProvider.");
  }
  return ctx;
}

export type OverviewFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface CollectionOverviewController {
  readonly getOverview: () => CollectionOverviewData | null;
  readonly getInFlightRefresh: () => Promise<CollectionOverviewData | null> | null;
  readonly setOverview: (next: CollectionOverviewData) => CollectionOverviewData;
  readonly refreshOverview: () => Promise<CollectionOverviewData | null>;
}

export interface CollectionOverviewControllerOptions {
  readonly initialOverview: CollectionOverviewData | null;
  readonly onChange: (overview: CollectionOverviewData) => void;
  readonly fetch?: OverviewFetch;
}

function isOlderRevisionForSameCollection(
  current: CollectionOverviewData,
  next: CollectionOverviewData,
): boolean {
  return (
    current.collection.id === next.collection.id &&
    next.collection.revision < current.collection.revision
  );
}

export function createCollectionOverviewController(
  options: CollectionOverviewControllerOptions,
): CollectionOverviewController {
  let current = options.initialOverview;
  let epoch = 0;
  let inFlightRefresh: Promise<CollectionOverviewData | null> | null = null;

  const setOverview = (next: CollectionOverviewData): CollectionOverviewData => {
    if (current !== null && isOlderRevisionForSameCollection(current, next)) {
      return current;
    }
    epoch += 1;
    inFlightRefresh = null;
    current = next;
    options.onChange(next);
    return next;
  };

  const refreshOverview = (): Promise<CollectionOverviewData | null> => {
    const requestEpoch = ++epoch;

    const run = (async (): Promise<CollectionOverviewData | null> => {
      let response: Response;
      try {
        response = await (options.fetch
          ? options.fetch("/api/collection/overview", { credentials: "same-origin" })
          : fetch("/api/collection/overview", { credentials: "same-origin" }));
      } catch (error) {
        if (requestEpoch !== epoch) {
          return current;
        }
        throw error;
      }

      if (requestEpoch !== epoch) {
        return current;
      }
      if (!response.ok) {
        return null;
      }

      let payload: { overview?: CollectionOverviewData };
      try {
        payload = (await response.json()) as { overview?: CollectionOverviewData };
      } catch (error) {
        if (requestEpoch !== epoch) {
          return current;
        }
        throw error;
      }

      if (requestEpoch !== epoch) {
        return current;
      }
      if (!payload.overview) {
        return null;
      }
      if (current !== null && isOlderRevisionForSameCollection(current, payload.overview)) {
        return current;
      }

      current = payload.overview;
      options.onChange(payload.overview);
      return payload.overview;
    })();

    inFlightRefresh = run;
    void run.then(
      () => {
        if (inFlightRefresh === run) {
          inFlightRefresh = null;
        }
      },
      () => {
        if (inFlightRefresh === run) {
          inFlightRefresh = null;
        }
      },
    );
    return run;
  };

  return {
    getOverview: () => current,
    getInFlightRefresh: () => inFlightRefresh,
    setOverview,
    refreshOverview,
  };
}

export function CollectionProvider({
  initialOverview,
  children,
}: {
  readonly initialOverview: CollectionOverviewData | null;
  readonly children: ReactNode;
}) {
  const [overview, setOverviewState] = useState<CollectionOverviewData | null>(initialOverview);
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerDeckId, setComposerDeckId] = useState<string | undefined>(undefined);
  const [composerNoteTypeId, setComposerNoteTypeId] = useState<string | undefined>(undefined);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [composerLoadError, setComposerLoadError] = useState<string | null>(null);
  const [distractionFree, setDistractionFree] = useState<boolean | null>(null);
  const [contextualPaletteActions, setContextualPaletteActions] = useState<
    readonly CommandPaletteItem[]
  >([]);
  const composerDialogRef = useRef<HTMLDivElement | null>(null);
  const lastInitialOverviewRef = useRef(initialOverview);
  const controllerRef = useRef<CollectionOverviewController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createCollectionOverviewController({
      initialOverview,
      onChange: setOverviewState,
    });
  }
  const controller = controllerRef.current;

  const setOverview = useCallback(
    (next: CollectionOverviewData) => {
      controller.setOverview(next);
    },
    [controller],
  );

  useEffect(() => {
    if (!initialOverview || initialOverview === lastInitialOverviewRef.current) {
      return;
    }
    lastInitialOverviewRef.current = initialOverview;
    setOverview(initialOverview);
  }, [initialOverview, setOverview]);

  const refreshOverview = useCallback(() => controller.refreshOverview(), [controller]);

  const openAddNote = useCallback(
    (options?: OpenAddNoteOptions) => {
      setComposerLoadError(null);
      setComposerDeckId(options?.deckId);
      setComposerNoteTypeId(options?.noteTypeId);
      setComposerOpen(true);

      if (!controller.getOverview()) {
        setLoadingOverview(true);
        void (async () => {
          try {
            let loaded = await refreshOverview();
            while (!loaded) {
              const currentOverview = controller.getOverview();
              if (currentOverview) {
                loaded = currentOverview;
                break;
              }
              const nextRefresh = controller.getInFlightRefresh();
              if (!nextRefresh) {
                break;
              }
              loaded = await nextRefresh;
            }
            if (!loaded) {
              setComposerLoadError("Could not load your Collection.");
            }
          } catch {
            setComposerLoadError("Could not load your Collection.");
          } finally {
            setLoadingOverview(false);
          }
        })();
      }
    },
    [controller, refreshOverview],
  );

  useModalFocusTrap({
    open: composerOpen,
    containerRef: composerDialogRef,
    onClose: () => setComposerOpen(false),
    yieldToAlertDialog: true,
  });

  const handleCreateNote = useCallback(
    async (payload: NoteComposerSubmitPayload): Promise<NoteComposerSubmitResult> => {
      const response = await fetch("/api/collection/notes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          noteTypeId: payload.noteTypeId,
          deckId: payload.deckId,
          fields: payload.fields,
          tags: payload.tags,
          operationId: createOperationId(),
        }),
      });

      const body = (await response.json().catch(() => null)) as {
        note?: CreateStandardNoteData;
        overview?: CollectionOverviewData;
        error?: string;
      } | null;

      if (!response.ok || !body?.note) {
        throw new Error(body?.error ?? "Could not add Note.");
      }

      if (body.overview) {
        setOverview(body.overview);
      } else {
        void refreshOverview();
      }

      const targetDeck = (body.overview ?? controller.getOverview())?.decks.find(
        (d) => d.id === payload.deckId,
      );
      return {
        noteId: body.note.noteId,
        cardCount: body.note.generatedCards.length,
        deckPath: targetDeck?.path ?? "Default",
      };
    },
    [controller, refreshOverview, setOverview],
  );

  const value = useMemo<CollectionContextValue>(
    () => ({
      overview,
      setOverview,
      refreshOverview,
      openAddNote,
      distractionFree,
      setDistractionFree,
      contextualPaletteActions,
      setContextualPaletteActions,
    }),
    [
      overview,
      setOverview,
      refreshOverview,
      openAddNote,
      distractionFree,
      contextualPaletteActions,
    ],
  );

  const deckOptions = useMemo(
    () =>
      (overview?.decks ?? []).map((deck) => ({
        id: deck.id,
        name: deck.name,
        path: deck.path,
      })),
    [overview],
  );

  return (
    <CollectionContext.Provider value={value}>
      {children}

      {composerOpen ? (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto p-3 sm:p-6">
          <button
            type="button"
            tabIndex={-1}
            aria-label="Close Add Note backdrop"
            onClick={() => setComposerOpen(false)}
            className="fixed inset-0 bg-black/50"
          />
          <div
            ref={composerDialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="Add Note"
            className="relative z-10 my-4 w-full max-w-5xl rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-2xl sm:p-6"
          >
            {loadingOverview ? (
              <p className="py-10 text-center text-sm text-muted-foreground">
                Loading your Collection...
              </p>
            ) : composerLoadError ? (
              <div role="alert" className="space-y-3 py-4 text-sm text-destructive-text">
                <p>{composerLoadError}</p>
                <button
                  type="button"
                  onClick={() => setComposerOpen(false)}
                  className="rounded-md border border-input bg-background px-3 py-1.5 text-foreground"
                >
                  Close
                </button>
              </div>
            ) : overview ? (
              <StandardNoteComposer
                noteTypes={overview.noteTypes}
                decks={deckOptions}
                existingTags={overview.tags}
                initialDeckId={composerDeckId ?? overview.defaultDeckId}
                initialNoteTypeId={composerNoteTypeId}
                customFieldEditors={NOTE_EDITOR_CUSTOM_FIELD_EDITORS}
                onCheckDuplicate={checkCollectionNoteDuplicateApi}
                onUploadMedia={uploadCollectionMediaFile}
                onResolveMediaUrls={resolveCollectionMediaUrls}
                onSubmit={handleCreateNote}
                onClose={() => setComposerOpen(false)}
              />
            ) : null}
          </div>
        </div>
      ) : null}
    </CollectionContext.Provider>
  );
}
