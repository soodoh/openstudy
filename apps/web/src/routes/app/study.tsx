import { DEFAULT_STUDY_PREFERENCES, type ExamDeadline } from "@openstudy/domain";
import {
  ActiveReview,
  type ActiveReviewCardAction,
  AllCaughtUpScreen,
  Button,
  DeckOverviewScreen,
  EditNoteDrawer,
  NoteEditor,
  type ResetCardsDialogSubmitPayload,
  type SetDueDateDialogSubmitPayload,
} from "@openstudy/ui";
import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useCollection } from "../../components/collection-context";
import { CustomStudyLauncher } from "../../components/custom-study-launcher";
import {
  type DeckMutationOverviewResult,
  patchDeckApi,
  setDeckTodayLimitsApi,
  unburyDeckApi,
} from "../../lib/deck-client";
import { emptyFilteredDeckApi, rebuildFilteredDeckApi } from "../../lib/filtered-deck-client";
import { getHttpErrorStatus, isStaleBaseRevisionError } from "../../lib/http-error";
import {
  readLastActiveStudyTargetFromStorage,
  writeLastActiveStudyTarget,
} from "../../lib/last-active-study";
import { useSignedMediaUrlRefresh } from "../../lib/media-capability-refresh";
import {
  checkCollectionNoteDuplicateApi,
  extractOrphanedCardsForEditor,
  NOTE_EDITOR_CUSTOM_FIELD_EDITORS,
  resolveCollectionMediaUrls,
  uploadCollectionMediaFile,
} from "../../lib/note-editor-client";
import { formatPageTitle } from "../../lib/page-title";
import { useStudySessionController } from "../../lib/study-session-controller";
import { getStudySessionFn } from "../../server/collection-fns";
import type { StudySessionData } from "../../server/runtime-registry";

const STALE_COLLECTION_MESSAGE = "Your Collection changed elsewhere. Please try again.";

function getStudyPageTitle(session: StudySessionData | null, hasLoaderData: boolean): string {
  const page = session
    ? session.status === "caught_up" && session.scope === "collection"
      ? "Study"
      : `Study ${session.deckName}`
    : hasLoaderData
      ? "Deck not found"
      : "Study";
  return formatPageTitle(page);
}

export const Route = createFileRoute("/app/study")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { readonly deckId?: string; readonly filteredDeckId?: string } => ({
    deckId:
      typeof search.deckId === "string" && search.deckId.length > 0 ? search.deckId : undefined,
    filteredDeckId:
      typeof search.filteredDeckId === "string" && search.filteredDeckId.length > 0
        ? search.filteredDeckId
        : undefined,
  }),
  loaderDeps: ({ search }) => ({
    deckId: search.deckId,
    filteredDeckId: search.filteredDeckId,
  }),
  loader: async ({ deps, context }) => {
    try {
      const userId = context.session.user.id;
      const storedTarget =
        !deps.deckId && !deps.filteredDeckId && typeof window !== "undefined"
          ? readLastActiveStudyTargetFromStorage(userId)
          : null;

      const result = await getStudySessionFn({
        data: {
          deckId: deps.deckId,
          filteredDeckId: deps.filteredDeckId,
          lastDeckId: storedTarget?.kind === "deck" ? storedTarget.deckId : undefined,
          lastFilteredDeckId:
            storedTarget?.kind === "filtered_deck" ? storedTarget.filteredDeckId : undefined,
        },
      });
      if (result.status === "unauthenticated") {
        throw redirect({ to: "/sign-in" });
      }
      if (result.status === "not_found") {
        return {
          userId,
          initialSession: null as StudySessionData | null,
          notFoundError: result.error,
        };
      }
      return {
        userId,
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
          userId: context.session.user.id,
          initialSession: null as StudySessionData | null,
          notFoundError: deps.filteredDeckId
            ? `Filtered Deck "${deps.filteredDeckId}" not found.`
            : deps.deckId
              ? `Deck "${deps.deckId}" not found.`
              : "No active Decks found.",
        };
      }
      throw error;
    }
  },
  head: ({ loaderData }) => ({
    meta: [{ title: getStudyPageTitle(loaderData?.initialSession ?? null, Boolean(loaderData)) }],
  }),
  component: ActiveStudyPage,
});

function ActiveStudyPage() {
  const { userId, initialSession, notFoundError } = Route.useLoaderData();
  const navigate = useNavigate();
  const {
    overview,
    setOverview,
    refreshOverview,
    openAddNote,
    setDistractionFree,
    setContextualPaletteActions,
  } = useCollection();

  const { state, controller } = useStudySessionController({
    initialSession,
    overviewRevision: overview?.collection.revision,
    onOverviewUpdated: setOverview,
    onOverviewRefreshNeeded: refreshOverview,
  });
  const { session, reveal, undoStack, toast, announcement, cardInfo, editNote } = state;

  const [caughtUpBusy, setCaughtUpBusy] = useState(false);
  const [customStudyOpen, setCustomStudyOpen] = useState(false);
  const busy = state.busy || caughtUpBusy;

  // Keep document.title in sync if Custom Study switches the active Deck in-page.
  useEffect(() => {
    const nextTitle = getStudyPageTitle(session, true);
    if (typeof document !== "undefined" && document.title !== nextTitle) {
      document.title = nextTitle;
    }
  }, [session]);

  // Remember the last active studied Deck or Filtered Deck for smart mobile Study tab resume
  useEffect(() => {
    if (!session || (session.status !== "active" && session.status !== "waiting_learning")) {
      return;
    }
    if (session.scope === "filtered_deck" && session.filteredDeckId) {
      writeLastActiveStudyTarget(userId, {
        kind: "filtered_deck",
        filteredDeckId: session.filteredDeckId,
      });
    } else if (session.scope === "deck") {
      writeLastActiveStudyTarget(userId, { kind: "deck", deckId: session.deckId });
    }
  }, [session, userId]);

  // Refresh Collection overview when reaching caught_up so Deck Overview displays live buried/deadline/limit data
  useEffect(() => {
    if (session?.status === "caught_up") {
      void refreshOverview();
    }
  }, [session?.status, refreshOverview]);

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

  const handleExit = useCallback(() => {
    setDistractionFree(false);
    void refreshOverview();
    void navigate({ to: "/app" });
  }, [navigate, refreshOverview, setDistractionFree]);

  const handleCardAction = useCallback(
    (action: ActiveReviewCardAction) => controller.applyCardAction({ kind: action }),
    [controller],
  );

  const handleSetDueDate = useCallback(
    (payload: SetDueDateDialogSubmitPayload) =>
      controller.applyCardAction({ kind: "set_due_date", payload }),
    [controller],
  );

  const handleResetCard = useCallback(
    (payload: ResetCardsDialogSubmitPayload) =>
      controller.applyCardAction({ kind: "reset_card", payload }),
    [controller],
  );

  const handleStudyEarly = useCallback(
    () => controller.reloadSession({ studyEarly: true }),
    [controller],
  );

  const handleWaitingDueReached = useCallback(
    () => controller.reloadSession({ studyEarly: false }),
    [controller],
  );

  const handleOpenCardInfo = useCallback(() => {
    void controller.openCardInfo();
  }, [controller]);

  const handleOpenEditNote = useCallback(() => {
    void controller.openEditNote();
  }, [controller]);

  const handleMediaError = useCallback(() => {
    controller.showFeedback({
      idPrefix: "media-err",
      message: "A media asset on this Card failed to load.",
      tone: "error",
    });
  }, [controller]);

  const handleUploadMediaInReview = useCallback(
    (file: File) =>
      uploadCollectionMediaFile(file, {
        onRevisionChange: (revision) => {
          controller.updateEditNoteRevision(revision);
        },
      }),
    [controller],
  );

  const refreshCaughtUpAfterStale = useCallback(async (): Promise<void> => {
    const [nextOverview] = await Promise.all([
      refreshOverview().catch(() => null),
      controller.refreshCaughtUpSession(),
    ]);
    if (nextOverview) {
      controller.syncOverviewRevision(nextOverview.collection.revision);
    }
  }, [controller, refreshOverview]);

  const handleUnburyFromCaughtUp = useCallback(async () => {
    const currentSession = controller.getSnapshot().session;
    if (!currentSession) {
      return;
    }
    setCaughtUpBusy(true);
    try {
      const res = await unburyDeckApi({
        deckId: currentSession.deckId,
        baseRevision: controller.getSnapshot().observedRevision,
        fallbackError: "Could not unbury Cards.",
      });
      if (res.overview) {
        setOverview(res.overview);
        controller.syncOverviewRevision(res.overview.collection.revision);
      }
      const count = res.unburiedCardIds.length;
      const message =
        count > 0
          ? `Unburied ${count} ${count === 1 ? "Card" : "Cards"}. Click Study Now to continue.`
          : "No buried Cards to unbury.";
      controller.showFeedback({
        idPrefix: "unbury",
        message,
        tone: "info",
        announce: true,
      });
    } catch (error) {
      if (isStaleBaseRevisionError(error)) {
        await refreshCaughtUpAfterStale();
        controller.showFeedback({
          idPrefix: "stale",
          message: STALE_COLLECTION_MESSAGE,
          tone: "info",
          canUndo: false,
          announce: true,
        });
        return;
      }
      controller.showFeedback({
        idPrefix: "err",
        message: error instanceof Error ? error.message : "Could not unbury Cards.",
        tone: "error",
      });
    } finally {
      setCaughtUpBusy(false);
    }
  }, [controller, refreshCaughtUpAfterStale, setOverview]);

  const runCaughtUpDeckMutation = useCallback(
    async (
      run: (
        deckId: string,
        baseRevision: number | undefined,
      ) => Promise<DeckMutationOverviewResult>,
      successToast: { readonly idPrefix: string; readonly message: string },
    ) => {
      const currentSession = controller.getSnapshot().session;
      if (!currentSession) {
        return;
      }
      setCaughtUpBusy(true);
      try {
        const res = await run(currentSession.deckId, controller.getSnapshot().observedRevision);
        if (res.overview) {
          setOverview(res.overview);
          controller.syncOverviewRevision(res.overview.collection.revision);
        }
        controller.showFeedback({
          idPrefix: successToast.idPrefix,
          message: successToast.message,
          tone: "info",
          announce: true,
        });
      } catch (error) {
        if (isStaleBaseRevisionError(error)) {
          await refreshCaughtUpAfterStale();
          throw new Error(STALE_COLLECTION_MESSAGE);
        }
        throw error;
      } finally {
        setCaughtUpBusy(false);
      }
    },
    [controller, refreshCaughtUpAfterStale, setOverview],
  );

  const handleSaveTodayLimitsFromCaughtUp = useCallback(
    async ({
      newPerDay,
      reviewsPerDay,
    }: {
      readonly newPerDay: number | null;
      readonly reviewsPerDay: number | null;
    }) => {
      const currentSession = controller.getSnapshot().session;
      if (!currentSession) {
        return;
      }
      const studyDay = overview?.studyDay ?? currentSession.studyDay;
      await runCaughtUpDeckMutation(
        (deckId, baseRevision) =>
          setDeckTodayLimitsApi({
            deckId,
            limits: { studyDay, newPerDay, reviewsPerDay },
            baseRevision,
            fallbackError: "Could not save today's daily limits.",
          }),
        { idPrefix: "limits", message: `Updated today-only limits for ${studyDay}.` },
      );
    },
    [controller, overview?.studyDay, runCaughtUpDeckMutation],
  );

  const handleClearTodayLimitsFromCaughtUp = useCallback(async () => {
    await runCaughtUpDeckMutation(
      (deckId, baseRevision) =>
        setDeckTodayLimitsApi({
          deckId,
          limits: null,
          baseRevision,
          fallbackError: "Could not reset today's daily limits.",
        }),
      { idPrefix: "limits-clear", message: "Reset today-only daily limits." },
    );
  }, [runCaughtUpDeckMutation]);

  const handleSaveExamDeadlineFromCaughtUp = useCallback(
    async (examDeadline: ExamDeadline | null) => {
      await runCaughtUpDeckMutation(
        (deckId, baseRevision) =>
          patchDeckApi({
            deckId,
            overrides: { examDeadline },
            baseRevision,
            fallbackError: "Could not save Exam Deadline.",
          }),
        {
          idPrefix: "exam",
          message: examDeadline
            ? `Saved Exam Deadline (${examDeadline.targetDate}).`
            : "Removed Exam Deadline.",
        },
      );
    },
    [runCaughtUpDeckMutation],
  );

  const runCaughtUpFilteredDeckAction = useCallback(
    async (
      run: (filteredDeckId: string, baseRevision: number | null) => Promise<void>,
      fallbackError: string,
    ) => {
      const currentSession = controller.getSnapshot().session;
      if (!currentSession?.filteredDeckId) {
        return;
      }
      setCaughtUpBusy(true);
      try {
        await run(currentSession.filteredDeckId, controller.getSnapshot().observedRevision ?? null);
      } catch (error) {
        if (isStaleBaseRevisionError(error)) {
          await refreshCaughtUpAfterStale();
          controller.showFeedback({
            idPrefix: "stale",
            message: STALE_COLLECTION_MESSAGE,
            tone: "info",
            canUndo: false,
            announce: true,
          });
          return;
        }
        controller.showFeedback({
          idPrefix: "err",
          message: error instanceof Error ? error.message : fallbackError,
          tone: "error",
        });
      } finally {
        setCaughtUpBusy(false);
      }
    },
    [controller, refreshCaughtUpAfterStale],
  );

  const handleRebuildActiveFilteredDeck = useCallback(
    () =>
      runCaughtUpFilteredDeckAction(async (filteredDeckId, baseRevision) => {
        const res = await rebuildFilteredDeckApi(filteredDeckId, baseRevision);
        if (res.overview) {
          setOverview(res.overview);
          controller.syncOverviewRevision(res.overview.collection.revision);
        }
        controller.showFeedback({
          idPrefix: "rebuild",
          message: `Rebuilt Filtered Deck (${res.pulledCount} ${res.pulledCount === 1 ? "Card" : "Cards"}).`,
          tone: "info",
          canUndo: false,
          announce: true,
        });
        await controller.reloadSession({ studyEarly: false });
      }, "Could not rebuild Filtered Deck."),
    [controller, runCaughtUpFilteredDeckAction, setOverview],
  );

  const handleEmptyActiveFilteredDeck = useCallback(
    () =>
      runCaughtUpFilteredDeckAction(async (filteredDeckId, baseRevision) => {
        const res = await emptyFilteredDeckApi(filteredDeckId, baseRevision);
        if (res.overview) {
          setOverview(res.overview);
          controller.syncOverviewRevision(res.overview.collection.revision);
        }
        controller.showFeedback({
          idPrefix: "empty",
          message: `Returned ${res.returnedCount} ${res.returnedCount === 1 ? "Card" : "Cards"} to Home Decks.`,
          tone: "info",
          announce: true,
        });
        await controller.reloadSession({ studyEarly: false });
      }, "Could not empty Filtered Deck."),
    [controller, runCaughtUpFilteredDeckAction, setOverview],
  );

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

  const mediaSources = useMemo(() => {
    const list: Array<{
      readonly urls: Readonly<Record<string, string>>;
      readonly expiresAt: number | null;
    }> = [];
    if (session?.card) {
      list.push({
        urls: session.card.mediaUrls,
        expiresAt: session.card.mediaUrlsExpiresAt,
      });
    }
    if (reveal) {
      list.push({
        urls: reveal.mediaUrls,
        expiresAt: reveal.mediaUrlsExpiresAt,
      });
    }
    return list;
  }, [session?.card, reveal]);

  const activeMediaUrls = useSignedMediaUrlRefresh({
    cardKey: activeCardKey,
    mediaAssetIds: activeMediaAssetIds,
    sources: mediaSources,
  });

  const activeMediaMimeTypes = useMemo<Readonly<Record<string, string>>>(() => {
    return {
      ...(session?.card?.mediaMimeTypes ?? {}),
      ...(reveal?.mediaMimeTypes ?? {}),
    };
  }, [session?.card?.mediaMimeTypes, reveal?.mediaMimeTypes]);

  const allowedMediaOrigin =
    session?.allowedMediaOrigin ?? (typeof window !== "undefined" ? window.location.origin : null);

  const editDeckOptions = useMemo(() => {
    if (overview?.decks && overview.decks.length > 0) {
      return overview.decks.map((d) => ({ id: d.id, name: d.name, path: d.path }));
    }
    if (session?.card) {
      return [
        {
          id: session.card.homeDeckId,
          name: session.card.homeDeckName,
          path: session.card.homeDeckPath,
        },
      ];
    }
    return [];
  }, [overview?.decks, session?.card]);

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

  // Smart mobile Study tab entry when zero Decks across the Collection have cards due
  if (session.status === "caught_up" && session.scope === "collection") {
    const collectionTotalBuried = (overview?.decks ?? [])
      .filter((d) => d.parentDeckId === null)
      .reduce((sum, d) => sum + d.buriedCount, 0);

    return (
      <>
        <AllCaughtUpScreen
          totalCardsInCollection={session.totalCardsInDeck}
          totalBuriedCount={collectionTotalBuried}
          studyDay={session.studyDay}
          customStudySlot={
            <Button
              type="button"
              variant="outline"
              disabled={busy || !overview}
              data-testid="open-custom-study-button"
              onClick={() => setCustomStudyOpen(true)}
              className="min-h-11"
            >
              Custom Study
            </Button>
          }
          onBackToDecks={handleExit}
          onAddNote={() => openAddNote()}
        />
        <CustomStudyLauncher
          open={customStudyOpen}
          overview={overview}
          initialDeckId={null}
          onClose={() => setCustomStudyOpen(false)}
          onLimitsUpdated={async (updatedDeckId) => {
            await controller.reloadSession({ studyEarly: false, overrideDeckId: updatedDeckId });
          }}
        />
      </>
    );
  }

  const caughtUpDeckSummary =
    session.status === "caught_up" && session.scope === "deck"
      ? (overview?.decks.find((d) => d.id === session.deckId) ?? null)
      : null;
  const caughtUpPreset =
    caughtUpDeckSummary && overview
      ? (overview.presets.find((p) => p.id === caughtUpDeckSummary.presetId) ?? null)
      : null;
  const topUndo = undoStack.length > 0 ? undoStack[undoStack.length - 1] : null;

  const caughtUpFilteredDeckContent =
    session.status === "caught_up" && session.scope === "filtered_deck" ? (
      <section
        aria-labelledby="filtered-deck-done-heading"
        data-testid="filtered-deck-caught-up"
        className="rounded-2xl border border-border bg-card p-6 text-card-foreground shadow-xs sm:p-8"
      >
        <div className="space-y-1.5">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {session.filteredDeckMode === "cram" ? "Filtered · Cram" : "Filtered · Reschedule"}
          </p>
          <h1 id="filtered-deck-done-heading" className="text-2xl font-semibold tracking-tight">
            {session.deckName}
          </h1>
          <p className="text-sm text-muted-foreground">
            All Cards in this Filtered Deck have been studied or returned to their Home Decks.
          </p>
        </div>
        <div className="mt-6 flex flex-wrap items-center gap-3">
          <Button
            type="button"
            disabled={busy}
            data-testid="filtered-deck-caught-up-rebuild"
            onClick={() => void handleRebuildActiveFilteredDeck()}
            className="min-h-11"
          >
            Rebuild Filtered Deck
          </Button>
          {session.totalCardsInDeck > 0 ? (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              data-testid="filtered-deck-caught-up-empty"
              onClick={() => void handleEmptyActiveFilteredDeck()}
              className="min-h-11"
            >
              Empty to Home Decks
            </Button>
          ) : null}
          {topUndo ? (
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              data-testid="filtered-deck-caught-up-undo"
              onClick={() => void controller.undo()}
              className="min-h-11"
            >
              Undo
            </Button>
          ) : null}
          <Button type="button" variant="outline" onClick={handleExit} className="min-h-11">
            Back to Decks
          </Button>
        </div>
      </section>
    ) : undefined;

  const caughtUpDeckOverviewContent =
    caughtUpFilteredDeckContent ??
    (session.status === "caught_up" && caughtUpDeckSummary ? (
      <DeckOverviewScreen
        deck={caughtUpDeckSummary}
        preset={caughtUpPreset}
        currentStudyDay={overview?.studyDay ?? session.studyDay}
        busy={busy}
        topUndoLabel={topUndo?.label ?? null}
        customStudySlot={
          <Button
            type="button"
            variant="outline"
            disabled={busy || !overview}
            data-testid="open-custom-study-button"
            onClick={() => setCustomStudyOpen(true)}
            className="min-h-11"
          >
            Custom Study
          </Button>
        }
        onStudyNow={() => void controller.reloadSession({ studyEarly: false })}
        onBackToDecks={handleExit}
        onAddNote={() => openAddNote({ deckId: session.deckId })}
        onUndo={topUndo ? () => void controller.undo() : undefined}
        onUnburySubtree={handleUnburyFromCaughtUp}
        onSaveTodayLimits={handleSaveTodayLimitsFromCaughtUp}
        onClearTodayLimits={handleClearTodayLimitsFromCaughtUp}
        onSaveExamDeadline={handleSaveExamDeadlineFromCaughtUp}
      />
    ) : undefined);

  const studyPrefs = overview?.collection.uiPreferences.study ?? DEFAULT_STUDY_PREFERENCES;

  return (
    <>
      <ActiveReview
        deckName={session.deckName}
        deckPath={session.deckPath}
        filteredDeckMode={session.filteredDeckMode ?? null}
        studyDay={session.studyDay}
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
        liveAnnouncement={announcement}
        showRemainingCounts={studyPrefs.showRemainingCounts}
        showNextIntervals={studyPrefs.showNextIntervals}
        defaultShowReviewTimer={studyPrefs.showReviewTimer}
        swipeGesturesEnabled={studyPrefs.swipeGesturesEnabled}
        wakeLockEnabled={studyPrefs.wakeLockEnabled}
        cardInfoOpen={cardInfo.open}
        cardInfo={cardInfo.data}
        cardInfoLoading={cardInfo.loading}
        cardInfoError={cardInfo.error}
        editNoteOpen={editNote.open}
        allowedMediaOrigin={allowedMediaOrigin}
        mediaUrls={activeMediaUrls}
        caughtUpContent={caughtUpDeckOverviewContent}
        onExit={handleExit}
        onReveal={controller.reveal}
        onRate={controller.rate}
        onCardAction={handleCardAction}
        onSetDueDate={handleSetDueDate}
        onResetCard={handleResetCard}
        onUndo={controller.undo}
        onStudyEarly={handleStudyEarly}
        onWaitingDueReached={handleWaitingDueReached}
        onOpenCardInfo={handleOpenCardInfo}
        onCloseCardInfo={controller.closeCardInfo}
        onEditNote={handleOpenEditNote}
        onDismissToast={controller.dismissToast}
        onAddNote={() => openAddNote({ deckId: session.deckId })}
        onMediaError={handleMediaError}
        onRegisterContextualActions={setContextualPaletteActions}
      />

      <EditNoteDrawer open={editNote.open} onClose={controller.closeEditNote}>
        {editNote.loading ? (
          <div className="flex flex-1 items-center justify-center py-12 text-sm text-muted-foreground">
            Loading Note...
          </div>
        ) : editNote.error ? (
          <div role="alert" className="space-y-3 py-4 text-sm text-destructive-text">
            <p>{editNote.error}</p>
            <button
              type="button"
              onClick={controller.closeEditNote}
              className="rounded-md border border-input bg-background px-3 py-1.5 text-foreground"
            >
              Close
            </button>
          </div>
        ) : editNote.detail ? (
          <NoteEditor
            mode="edit"
            layout="stacked"
            heading="Edit Note"
            subtitle="Changes save immediately and refresh your active Card without resetting this study session."
            submitLabel="Save Note"
            closeLabel="Cancel"
            noteTypes={[editNote.detail.noteType]}
            decks={editDeckOptions}
            existingTags={overview?.tags ?? []}
            customFieldEditors={NOTE_EDITOR_CUSTOM_FIELD_EDITORS}
            allowedMediaOrigin={allowedMediaOrigin}
            initialMediaUrls={activeMediaUrls}
            initialMediaMimeTypes={activeMediaMimeTypes}
            initialNote={{
              id: editNote.detail.note.id,
              noteTypeId: editNote.detail.note.noteTypeId,
              deckId: session.card?.homeDeckId ?? editNote.detail.cards[0]?.deckId,
              fields: editNote.detail.note.fields,
              tags: editNote.detail.note.tags,
              orphanedCards: extractOrphanedCardsForEditor(editNote.detail),
            }}
            onCheckDuplicate={checkCollectionNoteDuplicateApi}
            onUploadMedia={handleUploadMediaInReview}
            onResolveMediaUrls={resolveCollectionMediaUrls}
            onSubmit={controller.saveEditNote}
            onClose={controller.closeEditNote}
          />
        ) : null}
      </EditNoteDrawer>
      <CustomStudyLauncher
        open={customStudyOpen}
        overview={overview}
        initialDeckId={session.scope === "deck" ? session.deckId : null}
        onClose={() => setCustomStudyOpen(false)}
        onLimitsUpdated={async (updatedDeckId) => {
          await controller.reloadSession({ studyEarly: false, overrideDeckId: updatedDeckId });
        }}
      />
    </>
  );
}
