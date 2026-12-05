import { DecksEmptyState, DeckTree } from "@openstudy/ui";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { renderAppRouterLink } from "../../components/app-navigation";
import { useCollection } from "../../components/collection-context";
import { getHttpErrorStatus } from "../../lib/http-error";
import { createOperationId } from "../../lib/operation-id";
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
  component: DecksIndexPage,
});

function DecksIndexPage() {
  const loaderData = Route.useLoaderData();
  const navigate = useNavigate();
  const { overview: collectionOverview, setOverview, openAddNote } = useCollection();
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    setOverview(loaderData.overview);
  }, [loaderData.overview, setOverview]);

  const activeOverview = collectionOverview ?? loaderData.overview;

  const handleSelectDeck = useCallback(
    (deckId: string) => {
      void navigate({
        to: "/app/study",
        search: { deckId },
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

  if (activeOverview.decks.length === 0) {
    return <DecksEmptyState renderLink={renderAppRouterLink} onAddNote={() => openAddNote()} />;
  }

  return (
    <DeckTree
      decks={activeOverview.decks}
      busy={busy}
      statusMessage={statusMessage}
      errorMessage={errorMessage}
      onDismissStatus={() => setStatusMessage(null)}
      onSelectDeck={handleSelectDeck}
      onAddNote={(deckId) => openAddNote({ deckId })}
      onCreateDeck={handleCreateDeck}
      onRenameDeck={handleRenameDeck}
      onMoveDeck={handleMoveDeck}
      onTrashDeck={handleTrashDeck}
      renderLink={renderAppRouterLink}
    />
  );
}
