import type { ExamDeadline } from "@openstudy/domain";
import { Button, DeckOverviewScreen } from "@openstudy/ui";
import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { useCollection } from "../../components/collection-context";
import { CustomStudyLauncher } from "../../components/custom-study-launcher";
import { getHttpErrorStatus } from "../../lib/http-error";
import { createOperationId } from "../../lib/operation-id";
import { formatPageTitle } from "../../lib/page-title";
import { getCollectionOverviewFn } from "../../server/collection-fns";
import type { CollectionOverviewData } from "../../server/runtime-registry";

export const Route = createFileRoute("/app/decks/$deckId")({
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
  head: ({ loaderData, params }) => {
    const deck = loaderData?.overview.decks.find((d) => d.id === params.deckId);
    const page = deck ? deck.path : loaderData ? "Deck not found" : "Deck";
    return { meta: [{ title: formatPageTitle(page) }] };
  },
  component: DeckOverviewPage,
});

function DeckOverviewPage() {
  const { deckId } = Route.useParams();
  const loaderData = Route.useLoaderData();
  const navigate = useNavigate();
  const { overview: collectionOverview, setOverview, openAddNote } = useCollection();

  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [customStudyOpen, setCustomStudyOpen] = useState(false);

  useEffect(() => {
    setOverview(loaderData.overview);
  }, [loaderData.overview, setOverview]);

  const activeOverview = collectionOverview ?? loaderData.overview;
  const deck = activeOverview.decks.find((d) => d.id === deckId) ?? null;
  const preset = deck ? (activeOverview.presets.find((p) => p.id === deck.presetId) ?? null) : null;

  const handleStudyNow = useCallback(() => {
    void navigate({
      to: "/app/study",
      search: { deckId },
    });
  }, [deckId, navigate]);

  const handleBackToDecks = useCallback(() => {
    void navigate({ to: "/app" });
  }, [navigate]);

  const handleUnburySubtree = useCallback(async () => {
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
        throw new Error(body?.error ?? "Could not unbury Cards.");
      }
      if (body?.overview) {
        setOverview(body.overview);
      }
      const count = body?.unburiedCardIds?.length ?? 0;
      setStatusMessage(
        count > 0
          ? `Unburied ${count} ${count === 1 ? "Card" : "Cards"}. Ready to study!`
          : "No buried Cards to unbury.",
      );
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not unbury Cards.");
    } finally {
      setBusy(false);
    }
  }, [activeOverview.collection.revision, deckId, setOverview]);

  const handleSaveTodayLimits = useCallback(
    async ({
      newPerDay,
      reviewsPerDay,
    }: {
      readonly newPerDay: number | null;
      readonly reviewsPerDay: number | null;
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
            overrides: {
              todayDailyLimits: {
                ...(newPerDay !== null ? { newPerDay } : {}),
                ...(reviewsPerDay !== null ? { reviewsPerDay } : {}),
                studyDay: activeOverview.studyDay,
              },
            },
            baseRevision: activeOverview.collection.revision,
            operationId: createOperationId(),
          }),
        });
        const body = (await response.json().catch(() => null)) as {
          overview?: CollectionOverviewData;
          error?: string;
        } | null;
        if (!response.ok) {
          throw new Error(body?.error ?? "Could not save today's daily limits.");
        }
        if (body?.overview) {
          setOverview(body.overview);
        }
        setStatusMessage(`Updated today-only limits for ${activeOverview.studyDay}.`);
      } finally {
        setBusy(false);
      }
    },
    [activeOverview.collection.revision, activeOverview.studyDay, deckId, setOverview],
  );

  const handleClearTodayLimits = useCallback(async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    setBusy(true);
    try {
      const response = await fetch(`/api/collection/decks/${encodeURIComponent(deckId)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          overrides: {
            todayDailyLimits: null,
          },
          baseRevision: activeOverview.collection.revision,
          operationId: createOperationId(),
        }),
      });
      const body = (await response.json().catch(() => null)) as {
        overview?: CollectionOverviewData;
        error?: string;
      } | null;
      if (!response.ok) {
        throw new Error(body?.error ?? "Could not reset today's daily limits.");
      }
      if (body?.overview) {
        setOverview(body.overview);
      }
      setStatusMessage("Reset today-only daily limits.");
    } finally {
      setBusy(false);
    }
  }, [activeOverview.collection.revision, deckId, setOverview]);

  const handleSaveExamDeadline = useCallback(
    async (examDeadline: ExamDeadline | null) => {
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
          throw new Error(body?.error ?? "Could not save Exam Deadline.");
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
    [activeOverview.collection.revision, deckId, setOverview],
  );

  if (!deck) {
    return (
      <section aria-labelledby="deck-not-found-heading" className="mx-auto max-w-xl space-y-4">
        <h1 id="deck-not-found-heading" className="text-2xl font-semibold tracking-tight">
          Deck not found
        </h1>
        <p className="text-sm text-muted-foreground">
          That Deck could not be found in your Collection.
        </p>
        <Link
          to="/app"
          className="inline-flex min-h-11 items-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Back to Decks
        </Link>
      </section>
    );
  }

  return (
    <>
      <DeckOverviewScreen
        deck={deck}
        preset={preset}
        currentStudyDay={activeOverview.studyDay}
        busy={busy}
        statusMessage={statusMessage}
        errorMessage={errorMessage}
        customStudySlot={
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            data-testid="open-custom-study-button"
            onClick={() => setCustomStudyOpen(true)}
            className="min-h-11"
          >
            Custom Study
          </Button>
        }
        onDismissStatus={() => setStatusMessage(null)}
        onStudyNow={handleStudyNow}
        onBackToDecks={handleBackToDecks}
        onAddNote={() => openAddNote({ deckId: deck.id })}
        onUnburySubtree={handleUnburySubtree}
        onSaveTodayLimits={handleSaveTodayLimits}
        onClearTodayLimits={handleClearTodayLimits}
        onSaveExamDeadline={handleSaveExamDeadline}
      />

      <CustomStudyLauncher
        open={customStudyOpen}
        overview={activeOverview}
        initialDeckId={deck.id}
        onClose={() => setCustomStudyOpen(false)}
      />
    </>
  );
}
