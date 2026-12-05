import {
  type NoteComposerDuplicateResult,
  type NoteComposerSubmitPayload,
  type NoteComposerSubmitResult,
  StandardNoteComposer,
} from "@openstudy/ui";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { fetchSignedMediaUrls } from "../lib/media-capability-refresh";
import { createOperationId } from "../lib/operation-id";
import type {
  CollectionOverviewData,
  CreateStandardNoteData,
  NoteDuplicateCheckResult,
} from "../server/runtime-registry";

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

  useEffect(() => {
    if (initialOverview) {
      setOverviewState(initialOverview);
    }
  }, [initialOverview]);

  const setOverview = useCallback((next: CollectionOverviewData) => {
    setOverviewState(next);
  }, []);

  const refreshOverview = useCallback(async (): Promise<CollectionOverviewData | null> => {
    const response = await fetch("/api/collection/overview", {
      credentials: "same-origin",
    });
    if (!response.ok) {
      return null;
    }
    const payload = (await response.json()) as { overview?: CollectionOverviewData };
    if (payload.overview) {
      setOverviewState(payload.overview);
      return payload.overview;
    }
    return null;
  }, []);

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

  // Escape closes Add Note dialog
  useEffect(() => {
    if (!composerOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setComposerOpen(false);
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [composerOpen]);

  const handleCheckDuplicate = useCallback(
    async (noteTypeId: string, sortFieldValue: string): Promise<NoteComposerDuplicateResult> => {
      const params = new URLSearchParams({
        noteTypeId,
        value: sortFieldValue,
      });
      const response = await fetch(`/api/collection/notes/duplicate-check?${params.toString()}`, {
        credentials: "same-origin",
      });
      if (!response.ok) {
        return { isDuplicate: false, matchingCount: 0 };
      }
      const payload = (await response.json()) as { duplicate?: NoteDuplicateCheckResult };
      return {
        isDuplicate: Boolean(payload.duplicate?.isDuplicate),
        matchingCount: payload.duplicate?.matchingCount ?? 0,
      };
    },
    [],
  );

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
        setOverviewState(body.overview);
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
    [overview, refreshOverview],
  );

  const value = useMemo<CollectionContextValue>(
    () => ({
      overview,
      setOverview,
      refreshOverview,
      openAddNote,
      distractionFree,
      setDistractionFree,
    }),
    [overview, setOverview, refreshOverview, openAddNote, distractionFree],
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
              <div role="alert" className="space-y-3 py-4 text-sm text-destructive">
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
                allowedMediaOrigin={typeof window !== "undefined" ? window.location.origin : null}
                resolveMediaUrls={fetchSignedMediaUrls}
                onCheckDuplicate={handleCheckDuplicate}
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
