import { RATING_LABELS, type ReviewRating } from "@openstudy/domain";
import {
  ActiveReview,
  type ActiveReviewCardAction,
  type ActiveReviewToast,
  type CardInfoDetails,
} from "@openstudy/ui";
import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCollection } from "../../components/collection-context";
import { getHttpErrorStatus } from "../../lib/http-error";
import { useSignedMediaUrlRefresh } from "../../lib/media-capability-refresh";
import { createOperationId } from "../../lib/operation-id";
import { getStudySessionFn } from "../../server/collection-fns";
import type {
  RateStudyCardData,
  RevealStudyCardData,
  StudyCardActionData,
  StudyCardInfoData,
  StudySessionData,
  StudyUndoEntry,
  UndoStudyActionData,
} from "../../server/runtime-registry";

const STUDY_UNDO_STACK_LIMIT = 30;

const ACTION_TOAST_MESSAGES: Readonly<Record<ActiveReviewCardAction, string>> = {
  bury_card: "Buried Card until tomorrow.",
  bury_note: "Buried Note's Cards until tomorrow.",
  suspend_card: "Suspended Card.",
  suspend_note: "Suspended all Cards for this Note.",
};

export const Route = createFileRoute("/app/study")({
  validateSearch: (search: Record<string, unknown>): { readonly deckId?: string } => ({
    deckId:
      typeof search.deckId === "string" && search.deckId.length > 0 ? search.deckId : undefined,
  }),
  loaderDeps: ({ search }) => ({
    deckId: search.deckId,
  }),
  loader: async ({ deps }) => {
    try {
      const result = await getStudySessionFn({
        data: {
          deckId: deps.deckId,
        },
      });
      if (result.status === "unauthenticated") {
        throw redirect({ to: "/sign-in" });
      }
      if (result.status === "not_found") {
        return {
          initialSession: null as StudySessionData | null,
          notFoundError: result.error,
        };
      }
      return {
        initialSession: result.session,
        notFoundError: null as string | null,
      };
    } catch (error) {
      const status = getHttpErrorStatus(error);
      if (status === 403) {
        throw redirect({ to: "/sign-in" });
      }
      if (status === 404) {
        return {
          initialSession: null as StudySessionData | null,
          notFoundError: deps.deckId
            ? `Deck "${deps.deckId}" not found.`
            : "No active Decks found.",
        };
      }
      throw error;
    }
  },
  component: ActiveStudyPage,
});

function ActiveStudyPage() {
  const { initialSession, notFoundError } = Route.useLoaderData();
  const navigate = useNavigate();
  const { refreshOverview, openAddNote, setDistractionFree } = useCollection();

  const [session, setSession] = useState<StudySessionData | null>(initialSession);
  const [reveal, setReveal] = useState<RevealStudyCardData | null>(null);
  const [undoStack, setUndoStack] = useState<readonly StudyUndoEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<ActiveReviewToast | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState<string | null>(null);
  const [cardInfoOpen, setCardInfoOpen] = useState(false);
  const [cardInfo, setCardInfo] = useState<CardInfoDetails | null>(null);
  const [cardInfoLoading, setCardInfoLoading] = useState(false);
  const [cardInfoError, setCardInfoError] = useState<string | null>(null);

  const sessionDeckIdRef = useRef<string | null>(initialSession?.deckId ?? null);

  // Sync loader data when route search/deckId changes
  useEffect(() => {
    setSession(initialSession);
    setReveal(null);
    setToast(null);
    setCardInfoOpen(false);
    setCardInfo(null);
    if (sessionDeckIdRef.current !== (initialSession?.deckId ?? null)) {
      sessionDeckIdRef.current = initialSession?.deckId ?? null;
      setUndoStack([]);
    }
  }, [initialSession]);

  // Keep AppShell distraction-free chrome synced while studying; reset on unmount
  useEffect(() => {
    const shouldHideChrome = Boolean(
      session && (session.status === "active" || session.status === "waiting_learning"),
    );
    setDistractionFree(shouldHideChrome);
    return () => {
      setDistractionFree(null);
    };
  }, [session, setDistractionFree]);

  const pushUndoEntry = useCallback((entry: StudyUndoEntry) => {
    setUndoStack((prev) => [...prev, entry].slice(-STUDY_UNDO_STACK_LIMIT));
  }, []);

  const handleExit = useCallback(() => {
    setDistractionFree(false);
    void refreshOverview();
    void navigate({ to: "/app" });
  }, [navigate, refreshOverview, setDistractionFree]);

  const handleReveal = useCallback(
    async (input: { readonly cardId: string; readonly submittedAnswer?: string }) => {
      if (!session) {
        return;
      }
      setBusy(true);
      try {
        const response = await fetch("/api/study/reveal", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            deckId: session.deckId,
            cardId: input.cardId,
            seed: session.card?.seed,
            submittedAnswer: input.submittedAnswer,
            operationId: createOperationId(),
          }),
        });
        const body = (await response.json().catch(() => null)) as {
          reveal?: RevealStudyCardData;
          error?: string;
        } | null;

        if (!response.ok || !body?.reveal) {
          throw new Error(body?.error ?? "Could not reveal Card answer.");
        }

        setReveal(body.reveal);
        if (body.reveal.gradingResult) {
          setLiveAnnouncement(
            body.reveal.gradingResult.passed
              ? "Answer submitted: exact match."
              : "Answer submitted: differences highlighted.",
          );
        } else {
          setLiveAnnouncement("Answer revealed.");
        }
      } catch (error) {
        setToast({
          id: `err-${Date.now()}`,
          message: error instanceof Error ? error.message : "Could not reveal Card answer.",
          tone: "error",
        });
      } finally {
        setBusy(false);
      }
    },
    [session],
  );

  const handleRate = useCallback(
    async (input: {
      readonly cardId: string;
      readonly rating: ReviewRating;
      readonly durationMs: number;
      readonly attemptId: string | null;
    }) => {
      if (!session) {
        return;
      }
      setBusy(true);
      try {
        const response = await fetch("/api/study/rate", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            deckId: session.deckId,
            cardId: input.cardId,
            rating: input.rating,
            durationMs: input.durationMs,
            attemptId: input.attemptId,
            studyEarly: session.studyEarly,
            operationId: createOperationId(),
          }),
        });
        const body = (await response.json().catch(() => null)) as {
          rate?: RateStudyCardData;
          error?: string;
        } | null;

        if (!response.ok || !body?.rate) {
          throw new Error(body?.error ?? "Could not record Review.");
        }

        const rateData = body.rate;
        pushUndoEntry(rateData.undoEntry);
        setSession(rateData.nextSession);
        setReveal(null);
        setLiveAnnouncement(`Rated ${RATING_LABELS[input.rating]}.`);

        if (rateData.leechTriggered) {
          setToast({
            id: `leech-${Date.now()}`,
            message:
              rateData.leechActionApplied === "suspend"
                ? 'Card reached Leech threshold: tagged "leech" and auto-suspended.'
                : 'Card reached Leech threshold and tagged "leech".',
            tone: "warning",
            canUndo: true,
          });
        } else if (rateData.buriedSiblingIds.length > 0) {
          const count = rateData.buriedSiblingIds.length;
          setToast({
            id: `sib-${Date.now()}`,
            message: `Buried ${count} sibling ${count === 1 ? "Card" : "Cards"} until tomorrow.`,
            tone: "info",
            canUndo: false,
          });
        } else {
          setToast(null);
        }
      } catch (error) {
        setToast({
          id: `err-${Date.now()}`,
          message: error instanceof Error ? error.message : "Could not record Review.",
          tone: "error",
        });
      } finally {
        setBusy(false);
      }
    },
    [session, pushUndoEntry],
  );

  const handleCardAction = useCallback(
    async (action: ActiveReviewCardAction) => {
      if (!session?.card) {
        return;
      }
      setBusy(true);
      try {
        const response = await fetch("/api/study/action", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            deckId: session.deckId,
            cardId: session.card.cardId,
            action,
            studyEarly: session.studyEarly,
            operationId: createOperationId(),
          }),
        });
        const body = (await response.json().catch(() => null)) as {
          result?: StudyCardActionData;
          error?: string;
        } | null;

        if (!response.ok || !body?.result) {
          throw new Error(body?.error ?? "Could not apply Card action.");
        }

        pushUndoEntry(body.result.undoEntry);
        setSession(body.result.nextSession);
        setReveal(null);
        const msg = ACTION_TOAST_MESSAGES[action];
        setLiveAnnouncement(msg);
        setToast({
          id: `act-${Date.now()}`,
          message: msg,
          tone: "info",
          canUndo: true,
        });
      } catch (error) {
        setToast({
          id: `err-${Date.now()}`,
          message: error instanceof Error ? error.message : "Could not apply Card action.",
          tone: "error",
        });
      } finally {
        setBusy(false);
      }
    },
    [session, pushUndoEntry],
  );

  const handleUndo = useCallback(async () => {
    if (!session || undoStack.length === 0) {
      return;
    }
    const topEntry = undoStack[undoStack.length - 1];
    if (!topEntry) {
      return;
    }

    setBusy(true);
    try {
      const response = await fetch("/api/study/undo", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          deckId: session.deckId,
          entry: topEntry,
          studyEarly: session.studyEarly,
          operationId: createOperationId(),
        }),
      });
      const body = (await response.json().catch(() => null)) as {
        undo?: UndoStudyActionData;
        error?: string;
      } | null;

      if (!response.ok || !body?.undo) {
        throw new Error(body?.error ?? "Could not undo last action.");
      }

      setUndoStack((prev) => prev.slice(0, -1));
      setSession(body.undo.nextSession);
      setReveal(null);
      setLiveAnnouncement(`Undone: ${topEntry.label}.`);
      setToast({
        id: `undo-${Date.now()}`,
        message: `Undone: ${topEntry.label}.`,
        tone: "info",
        canUndo: false,
      });
    } catch (error) {
      setToast({
        id: `err-${Date.now()}`,
        message: error instanceof Error ? error.message : "Could not undo last action.",
        tone: "error",
      });
    } finally {
      setBusy(false);
    }
  }, [session, undoStack]);

  const fetchStudySession = useCallback(
    async (studyEarly: boolean) => {
      if (!session) {
        return;
      }
      setBusy(true);
      try {
        const params = new URLSearchParams({ deckId: session.deckId });
        if (studyEarly) {
          params.set("studyEarly", "1");
        }
        const response = await fetch(`/api/study/session?${params.toString()}`, {
          credentials: "same-origin",
        });
        const body = (await response.json().catch(() => null)) as {
          session?: StudySessionData;
          error?: string;
        } | null;
        if (!response.ok || !body?.session) {
          throw new Error(body?.error ?? "Could not load study session.");
        }
        setSession(body.session);
        setReveal(null);
      } catch (error) {
        setToast({
          id: `err-${Date.now()}`,
          message: error instanceof Error ? error.message : "Could not load study session.",
          tone: "error",
        });
      } finally {
        setBusy(false);
      }
    },
    [session],
  );

  const handleOpenCardInfo = useCallback(() => {
    const activeCardId = session?.card?.cardId;
    if (!activeCardId) {
      return;
    }
    setCardInfoOpen(true);
    setCardInfoLoading(true);
    setCardInfoError(null);
    void fetch(`/api/study/cards/${encodeURIComponent(activeCardId)}/info`, {
      credentials: "same-origin",
    })
      .then(async (response) => {
        const body = (await response.json().catch(() => null)) as {
          cardInfo?: StudyCardInfoData;
          error?: string;
        } | null;
        if (!response.ok || !body?.cardInfo) {
          throw new Error(body?.error ?? "Could not load Card Info.");
        }
        setCardInfo(body.cardInfo);
      })
      .catch((error: unknown) => {
        setCardInfoError(error instanceof Error ? error.message : "Could not load Card Info.");
      })
      .finally(() => {
        setCardInfoLoading(false);
      });
  }, [session]);

  const activeCardKey = session?.card ? `${session.card.cardId}:${session.card.seed}` : null;
  const activeMediaAssetIds = useMemo(() => {
    const ids = new Set<string>();
    for (const id of session?.card?.mediaAssetIds ?? []) {
      ids.add(id);
    }
    for (const id of reveal?.mediaAssetIds ?? []) {
      ids.add(id);
    }
    return [...ids];
  }, [session?.card?.mediaAssetIds, reveal?.mediaAssetIds]);

  const initialCardMediaUrls = useMemo(
    () => ({
      ...(session?.card?.mediaUrls ?? {}),
      ...(reveal?.mediaUrls ?? {}),
    }),
    [session?.card?.mediaUrls, reveal?.mediaUrls],
  );

  const earliestMediaExpiry = useMemo(() => {
    const candidates = [
      session?.card?.mediaUrlsExpiresAt ?? null,
      reveal?.mediaUrlsExpiresAt ?? null,
    ].filter((val): val is number => typeof val === "number");
    return candidates.length > 0 ? Math.min(...candidates) : null;
  }, [session?.card?.mediaUrlsExpiresAt, reveal?.mediaUrlsExpiresAt]);

  const activeMediaUrls = useSignedMediaUrlRefresh({
    cardKey: activeCardKey,
    mediaAssetIds: activeMediaAssetIds,
    initialMediaUrls: initialCardMediaUrls,
    initialExpiresAt: earliestMediaExpiry,
  });

  const allowedMediaOrigin =
    session?.allowedMediaOrigin ?? (typeof window !== "undefined" ? window.location.origin : null);

  if (!session) {
    return (
      <section aria-labelledby="study-not-found-heading" className="mx-auto max-w-xl space-y-4">
        <h1 id="study-not-found-heading" className="text-2xl font-semibold tracking-tight">
          Deck not found
        </h1>
        <p className="text-sm text-muted-foreground">
          {notFoundError ?? "That Deck could not be found in your Collection."}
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
    <ActiveReview
      deckName={session.deckName}
      deckPath={session.deckPath}
      status={session.status}
      counts={session.counts}
      totalCardsInDeck={session.totalCardsInDeck}
      card={session.card}
      reveal={reveal}
      nextWaitingLearningDueAt={session.nextWaitingLearningDueAt}
      waitingLearningCount={session.waitingLearningCount}
      studyEarly={session.studyEarly}
      busy={busy}
      undoStack={undoStack}
      toast={toast}
      liveAnnouncement={liveAnnouncement}
      cardInfoOpen={cardInfoOpen}
      cardInfo={cardInfo}
      cardInfoLoading={cardInfoLoading}
      cardInfoError={cardInfoError}
      allowedMediaOrigin={allowedMediaOrigin}
      mediaUrls={activeMediaUrls}
      onExit={handleExit}
      onReveal={handleReveal}
      onRate={handleRate}
      onCardAction={handleCardAction}
      onUndo={handleUndo}
      onStudyEarly={() => fetchStudySession(true)}
      onWaitingDueReached={() => fetchStudySession(false)}
      onOpenCardInfo={handleOpenCardInfo}
      onCloseCardInfo={() => setCardInfoOpen(false)}
      onDismissToast={() => setToast(null)}
      onAddNote={() => openAddNote({ deckId: session.deckId })}
    />
  );
}
