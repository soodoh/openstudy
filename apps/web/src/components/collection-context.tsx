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

  const setOverview = useCallback((next: CollectionOverviewData) => {
    setOverviewState((prev) =>
      prev &&
      prev.collection.id === next.collection.id &&
      next.collection.revision < prev.collection.revision
        ? prev
        : next,
    );
  }, []);

  useEffect(() => {
    if (initialOverview) {
      setOverview(initialOverview);
    }
  }, [initialOverview, setOverview]);

  const refreshOverview = useCallback(async (): Promise<CollectionOverviewData | null> => {
    const response = await fetch("/api/collection/overview", {
      credentials: "same-origin",
    });
    if (!response.ok) {
      return null;
    }
    const payload = (await response.json()) as { overview?: CollectionOverviewData };
    if (payload.overview) {
      setOverview(payload.overview);
      return payload.overview;
    }
    return null;
  }, [setOverview]);

  const openAddNote = useCallback(
    (options?: OpenAddNoteOptions) => {
      setComposerLoadError(null);
      setComposerDeckId(options?.deckId);
      setComposerNoteTypeId(options?.noteTypeId);
      setComposerOpen(true);

      if (!overview) {
        setLoadingOverview(true);
        void refreshOverview()
          .then((loaded) => {
            if (!loaded) {
              setComposerLoadError("Could not load your Collection.");
            }
          })
          .catch(() => {
            setComposerLoadError("Could not load your Collection.");
          })
          .finally(() => {
            setLoadingOverview(false);
          });
      }
    },
    [overview, refreshOverview],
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

      const targetDeck = (body.overview ?? overview)?.decks.find((d) => d.id === payload.deckId);
      return {
        noteId: body.note.noteId,
        cardCount: body.note.generatedCards.length,
        deckPath: targetDeck?.path ?? "Default",
      };
    },
    [overview, refreshOverview, setOverview],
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
