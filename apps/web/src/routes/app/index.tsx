import type { DeckOverrides, ExamDeadline } from "@openstudy/domain";
import {
  DecksEmptyState,
  DeckTree,
  FilteredDeckBuilderDialog,
  type FilteredDeckBuilderSubmitPayload,
  type FilteredDeckSectionItem,
  FilteredDecksSection,
} from "@openstudy/ui";
import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router";
import { useCallback, useContext, useEffect, useState } from "react";
import { renderAppRouterLink } from "../../components/app-navigation";
import { useCollection } from "../../components/collection-context";
import { CustomStudyLauncher } from "../../components/custom-study-launcher";
import {
  createFilteredDeckApi,
  deleteFilteredDeckApi,
  emptyFilteredDeckApi,
  previewFilteredDeckApi,
  rebuildFilteredDeckApi,
  updateFilteredDeckApi,
} from "../../lib/filtered-deck-client";
import { getHttpErrorStatus } from "../../lib/http-error";
import { createOperationId } from "../../lib/operation-id";
import { formatPageTitle } from "../../lib/page-title";
import {
  deckMediaBadge,
  deckMediaCount,
  deckMediaSectionId,
} from "../../offline/deck-media-display";
import { useDeckMedia } from "../../offline/use-deck-media";
import { OfflineReplicaContext } from "../../offline/use-offline-replica";
import { getCollectionOverviewFn } from "../../server/collection-fns";
import type { CollectionOverviewData } from "../../server/runtime-registry";

export const Route = createFileRoute("/app/")({
  loader: async () => {
    try {
      const result = await getCollectionOverviewFn();
      if (result.status !== "ok") {
        throw redirect({ to: "/sign-in" });
      }
      return { overview: result.overview };
    } catch (error) {
      if (getHttpErrorStatus(error) === 403) {
        throw redirect({ to: "/sign-in" });
      }
      throw error;
    }
  },
  head: () => ({ meta: [{ title: formatPageTitle("Decks") }] }),
  component: DecksIndexPage,
});

function DecksIndexPage() {
  const loaderData = Route.useLoaderData();
  const navigate = useNavigate();
  const { overview: collectionOverview, setOverview, openAddNote } = useCollection();
  const media = useDeckMedia(useContext(OfflineReplicaContext));
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [editingFilteredDeck, setEditingFilteredDeck] = useState<FilteredDeckSectionItem | null>(
    null,
  );
  const [customStudyOpen, setCustomStudyOpen] = useState(false);
  const [customStudyDeckId, setCustomStudyDeckId] = useState<string | null>(null);

  useEffect(() => {
    setOverview(loaderData.overview);
  }, [loaderData.overview, setOverview]);

  const activeOverview = collectionOverview ?? loaderData.overview;

  const handleSelectDeck = useCallback(
    (deckId: string) => {
      const target = activeOverview.decks.find((deck) => deck.id === deckId);
      const totalDue = target
        ? target.counts.newCount + target.counts.learnCount + target.counts.dueCount
        : 0;
      if (totalDue === 0) {
        void navigate({
          to: "/app/decks/$deckId",
          params: { deckId },
        });
        return;
      }
      void navigate({
        to: "/app/study",
        search: { deckId },
      });
    },
    [activeOverview.decks, navigate],
  );

  const handleOpenDeckOverview = useCallback(
    (deckId: string) => {
      void navigate({
        to: "/app/decks/$deckId",
        params: { deckId },
      });
    },
    [navigate],
  );

  const handleCreateDeck = useCallback(
    async ({
      name,
      parentDeckId,
    }: {
      readonly name: string;
      readonly parentDeckId: string | null;
    }) => {
      setErrorMessage(null);
      setStatusMessage(null);
      setBusy(true);
      try {
        const response = await fetch("/api/collection/decks", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            name,
            parentDeckId,
            operationId: createOperationId(),
          }),
        });
        const body = (await response.json().catch(() => null)) as {
          overview?: CollectionOverviewData;
          error?: string;
        } | null;

        if (!response.ok) {
          throw new Error(body?.error ?? "Could not create Deck.");
        }
        if (body?.overview) {
          setOverview(body.overview);
        }
        setStatusMessage(`Created Deck "${name}".`);
      } finally {
        setBusy(false);
      }
    },
    [setOverview],
  );

  const handleRenameDeck = useCallback(
    async ({ deckId, name }: { readonly deckId: string; readonly name: string }) => {
      setErrorMessage(null);
      setStatusMessage(null);
      setBusy(true);
      try {
        const response = await fetch(`/api/collection/decks/${encodeURIComponent(deckId)}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            name,
            operationId: createOperationId(),
          }),
        });
        const body = (await response.json().catch(() => null)) as {
          overview?: CollectionOverviewData;
          error?: string;
        } | null;

        if (!response.ok) {
          throw new Error(body?.error ?? "Could not rename Deck.");
        }
        if (body?.overview) {
          setOverview(body.overview);
        }
        setStatusMessage(`Renamed Deck to "${name}".`);
      } finally {
        setBusy(false);
      }
    },
    [setOverview],
  );

  const handleMoveDeck = useCallback(
    async ({
      deckId,
      parentDeckId,
    }: {
      readonly deckId: string;
      readonly parentDeckId: string | null;
    }) => {
      setErrorMessage(null);
      setStatusMessage(null);
      setBusy(true);
      try {
        const response = await fetch(`/api/collection/decks/${encodeURIComponent(deckId)}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            parentDeckId,
            operationId: createOperationId(),
          }),
        });
        const body = (await response.json().catch(() => null)) as {
          overview?: CollectionOverviewData;
          error?: string;
        } | null;

        if (!response.ok) {
          throw new Error(body?.error ?? "Could not move Deck.");
        }
        if (body?.overview) {
          setOverview(body.overview);
        }
        setStatusMessage("Moved Deck.");
      } finally {
        setBusy(false);
      }
    },
    [setOverview],
  );

  const handleUpdateDeckOverrides = useCallback(
    async ({
      deckId,
      presetId,
      overrides,
    }: {
      readonly deckId: string;
      readonly presetId: string;
      readonly overrides: DeckOverrides;
    }) => {
      setErrorMessage(null);
      setStatusMessage(null);
      setBusy(true);
      try {
        const response = await fetch(`/api/collection/decks/${encodeURIComponent(deckId)}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            presetId,
            overrides,
            baseRevision: activeOverview.collection.revision,
            operationId: createOperationId(),
          }),
        });
        const body = (await response.json().catch(() => null)) as {
          overview?: CollectionOverviewData;
          error?: string;
        } | null;

        if (!response.ok) {
          throw new Error(body?.error ?? "Could not save Deck Preset & overrides.");
        }
        if (body?.overview) {
          setOverview(body.overview);
        }
        setStatusMessage("Updated Deck Preset & overrides.");
      } finally {
        setBusy(false);
      }
    },
    [activeOverview.collection.revision, setOverview],
  );

  const handleUpdateExamDeadline = useCallback(
    async ({
      deckId,
      examDeadline,
    }: {
      readonly deckId: string;
      readonly examDeadline: ExamDeadline | null;
    }) => {
      setErrorMessage(null);
      setStatusMessage(null);
      setBusy(true);
      try {
        const response = await fetch(`/api/collection/decks/${encodeURIComponent(deckId)}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            overrides: { examDeadline },
            baseRevision: activeOverview.collection.revision,
            operationId: createOperationId(),
          }),
        });
        const body = (await response.json().catch(() => null)) as {
          overview?: CollectionOverviewData;
          error?: string;
        } | null;

        if (!response.ok) {
          throw new Error(body?.error ?? "Could not update Exam Deadline.");
        }
        if (body?.overview) {
          setOverview(body.overview);
        }
        setStatusMessage(
          examDeadline
            ? `Saved Exam Deadline (${examDeadline.targetDate}).`
            : "Removed Exam Deadline.",
        );
      } finally {
        setBusy(false);
      }
    },
    [activeOverview.collection.revision, setOverview],
  );

  const handleUnburyDeck = useCallback(
    async ({ deckId }: { readonly deckId: string }) => {
      setErrorMessage(null);
      setStatusMessage(null);
      setBusy(true);
      try {
        const response = await fetch(`/api/collection/decks/${encodeURIComponent(deckId)}/unbury`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            baseRevision: activeOverview.collection.revision,
            operationId: createOperationId(),
          }),
        });
        const body = (await response.json().catch(() => null)) as {
          unburiedCardIds?: readonly string[];
          overview?: CollectionOverviewData;
          error?: string;
        } | null;

        if (!response.ok) {
          throw new Error(body?.error ?? "Could not unbury Deck subtree.");
        }
        if (body?.overview) {
          setOverview(body.overview);
        }
        const count = body?.unburiedCardIds?.length ?? 0;
        setStatusMessage(
          count > 0
            ? `Unburied ${count} ${count === 1 ? "Card" : "Cards"}.`
            : "No buried Cards to unbury.",
        );
      } catch (error) {
        setErrorMessage(error instanceof Error ? error.message : "Could not unbury Deck subtree.");
      } finally {
        setBusy(false);
      }
    },
    [activeOverview.collection.revision, setOverview],
  );

  const handleApplyPresetToSubdecks = useCallback(
    async ({ deckId, presetId }: { readonly deckId: string; readonly presetId: string }) => {
      setErrorMessage(null);
      setStatusMessage(null);
      setBusy(true);
      try {
        const response = await fetch(
          `/api/collection/decks/${encodeURIComponent(deckId)}/apply-preset`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({
              presetId,
              baseRevision: activeOverview.collection.revision,
              operationId: createOperationId(),
            }),
          },
        );
        const body = (await response.json().catch(() => null)) as {
          updatedDeckIds?: readonly string[];
          overview?: CollectionOverviewData;
          error?: string;
        } | null;

        if (!response.ok) {
          throw new Error(body?.error ?? "Could not apply preset to subdecks.");
        }
        if (body?.overview) {
          setOverview(body.overview);
        }
        const count = body?.updatedDeckIds?.length ?? 1;
        setStatusMessage(
          `Applied preset to ${count} ${count === 1 ? "Deck" : "Decks"} in subtree.`,
        );
      } finally {
        setBusy(false);
      }
    },
    [activeOverview.collection.revision, setOverview],
  );

  const handleTrashDeck = useCallback(
    async ({ deckId }: { readonly deckId: string }) => {
      setErrorMessage(null);
      setStatusMessage(null);
      setBusy(true);
      try {
        const response = await fetch(`/api/collection/decks/${encodeURIComponent(deckId)}`, {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            operationId: createOperationId(),
          }),
        });
        const body = (await response.json().catch(() => null)) as {
          overview?: CollectionOverviewData;
          error?: string;
        } | null;

        if (!response.ok) {
          throw new Error(body?.error ?? "Could not move Deck to Trash.");
        }
        if (body?.overview) {
          setOverview(body.overview);
        }
        setStatusMessage("Moved Deck to Trash.");
      } finally {
        setBusy(false);
      }
    },
    [setOverview],
  );

  const handleStudyFilteredDeck = useCallback(
    (filteredDeckId: string) => {
      void navigate({
        to: "/app/study",
        search: { filteredDeckId },
      });
    },
    [navigate],
  );

  const handleSaveFilteredDeck = useCallback(
    async (payload: FilteredDeckBuilderSubmitPayload) => {
      setErrorMessage(null);
      setStatusMessage(null);
      setBusy(true);
      try {
        if (payload.filteredDeckId) {
          const res = await updateFilteredDeckApi({
            filteredDeckId: payload.filteredDeckId,
            name: payload.name,
            filters: payload.filters,
            reschedule: payload.reschedule,
            cramDelays: payload.cramDelays,
            rebuildNow: payload.rebuildNow,
            baseRevision: activeOverview.collection.revision,
          });
          if (res.overview) {
            setOverview(res.overview);
          }
          setStatusMessage(
            `Updated Filtered Deck "${payload.name}" (${res.pulledCount} ${res.pulledCount === 1 ? "Card" : "Cards"}).`,
          );
        } else {
          const res = await createFilteredDeckApi({
            name: payload.name,
            filters: payload.filters,
            reschedule: payload.reschedule,
            cramDelays: payload.cramDelays,
            buildNow: true,
            baseRevision: activeOverview.collection.revision,
          });
          if (res.overview) {
            setOverview(res.overview);
          }
          setStatusMessage(
            `Created Filtered Deck "${payload.name}" (${res.pulledCount} ${res.pulledCount === 1 ? "Card" : "Cards"}).`,
          );
        }
      } finally {
        setBusy(false);
      }
    },
    [activeOverview.collection.revision, setOverview],
  );

  const handleRebuildFilteredDeck = useCallback(
    async (filteredDeckId: string) => {
      setErrorMessage(null);
      setStatusMessage(null);
      setBusy(true);
      try {
        const res = await rebuildFilteredDeckApi(
          filteredDeckId,
          activeOverview.collection.revision,
        );
        if (res.overview) {
          setOverview(res.overview);
        }
        setStatusMessage(
          `Rebuilt Filtered Deck (${res.pulledCount} ${res.pulledCount === 1 ? "Card" : "Cards"}).`,
        );
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Could not rebuild Filtered Deck.");
      } finally {
        setBusy(false);
      }
    },
    [activeOverview.collection.revision, setOverview],
  );

  const handleEmptyFilteredDeck = useCallback(
    async (filteredDeckId: string) => {
      setErrorMessage(null);
      setStatusMessage(null);
      setBusy(true);
      try {
        const res = await emptyFilteredDeckApi(filteredDeckId, activeOverview.collection.revision);
        if (res.overview) {
          setOverview(res.overview);
        }
        setStatusMessage(
          `Emptied Filtered Deck (returned ${res.returnedCount} ${res.returnedCount === 1 ? "Card" : "Cards"} to Home Decks).`,
        );
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Could not empty Filtered Deck.");
      } finally {
        setBusy(false);
      }
    },
    [activeOverview.collection.revision, setOverview],
  );

  const handleDeleteFilteredDeck = useCallback(
    async (filteredDeckId: string) => {
      setErrorMessage(null);
      setStatusMessage(null);
      setBusy(true);
      try {
        const res = await deleteFilteredDeckApi(filteredDeckId, activeOverview.collection.revision);
        if (res.overview) {
          setOverview(res.overview);
        }
        setStatusMessage(
          `Deleted Filtered Deck (returned ${res.returnedCount} ${res.returnedCount === 1 ? "Card" : "Cards"} to Home Decks).`,
        );
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Could not delete Filtered Deck.");
      } finally {
        setBusy(false);
      }
    },
    [activeOverview.collection.revision, setOverview],
  );

  if (activeOverview.decks.length === 0) {
    return <DecksEmptyState renderLink={renderAppRouterLink} onAddNote={() => openAddNote()} />;
  }

  return (
    <div className="space-y-6">
      <DeckTree
        decks={activeOverview.decks}
        presets={activeOverview.presets}
        currentStudyDay={activeOverview.studyDay}
        upcomingExamDeadlines={activeOverview.upcomingExamDeadlines}
        busy={busy}
        statusMessage={statusMessage}
        errorMessage={errorMessage}
        onDismissStatus={() => setStatusMessage(null)}
        onSelectDeck={handleSelectDeck}
        onOpenDeckOverview={handleOpenDeckOverview}
        onExportDeck={(deckId) =>
          void navigate({ to: "/app/import-export", search: { panel: "export", deckId } })
        }
        onOpenCustomStudy={(deckId) => {
          setCustomStudyDeckId(deckId);
          setCustomStudyOpen(true);
        }}
        onAddNote={(deckId) => openAddNote({ deckId })}
        onCreateDeck={handleCreateDeck}
        onRenameDeck={handleRenameDeck}
        onMoveDeck={handleMoveDeck}
        onUpdateDeckOverrides={handleUpdateDeckOverrides}
        onUpdateExamDeadline={handleUpdateExamDeadline}
        onUnburyDeck={handleUnburyDeck}
        onApplyPresetToSubdecks={handleApplyPresetToSubdecks}
        onTrashDeck={handleTrashDeck}
        renderLink={renderAppRouterLink}
        renderDeckStatus={(deck) => {
          const status = media?.readiness.get(deck.id);
          if (!status) return null;
          return (
            <Link
              to="/app/sync"
              hash={deckMediaSectionId(deck.id)}
              aria-label={`${deck.name}: ${deckMediaCount(status)}`}
              className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center text-xs underline"
            >
              <span className="whitespace-nowrap rounded bg-secondary px-1.5 py-1 text-secondary-foreground">
                {deckMediaBadge(status)}
              </span>
            </Link>
          );
        }}
      />

      <FilteredDecksSection
        filteredDecks={activeOverview.filteredDecks}
        busy={busy}
        onNewFilteredDeck={() => {
          setEditingFilteredDeck(null);
          setBuilderOpen(true);
        }}
        onStudyFilteredDeck={handleStudyFilteredDeck}
        onRebuildFilteredDeck={handleRebuildFilteredDeck}
        onEmptyFilteredDeck={handleEmptyFilteredDeck}
        onEditFilteredDeck={(fd) => {
          setEditingFilteredDeck(fd);
          setBuilderOpen(true);
        }}
        onDeleteFilteredDeck={handleDeleteFilteredDeck}
      />

      <FilteredDeckBuilderDialog
        open={builderOpen}
        mode={editingFilteredDeck ? "edit" : "create"}
        initialFilteredDeck={editingFilteredDeck}
        onPreview={previewFilteredDeckApi}
        onSubmit={handleSaveFilteredDeck}
        onClose={() => {
          setBuilderOpen(false);
          setEditingFilteredDeck(null);
        }}
      />

      <CustomStudyLauncher
        open={customStudyOpen}
        overview={activeOverview}
        initialDeckId={customStudyDeckId}
        onClose={() => setCustomStudyOpen(false)}
      />
    </div>
  );
}
