import {
  DEFAULT_STUDY_PREFERENCES,
  type DeckOverrides,
  type ExamDeadline,
  RATING_LABELS,
  type ReviewRating,
} from "@openstudy/domain";
import {
  ActiveReview,
  type ActiveReviewCardAction,
  type ActiveReviewLiveAnnouncement,
  type ActiveReviewToast,
  AllCaughtUpScreen,
  Button,
  type CardInfoDetails,
  DeckOverviewScreen,
  EditNoteDrawer,
  NoteEditor,
  type NoteEditorSubmitPayload,
  type NoteEditorSubmitResult,
  type ResetCardsDialogSubmitPayload,
  type SetDueDateDialogSubmitPayload,
} from "@openstudy/ui";
import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCollection } from "../../components/collection-context";
import { CustomStudyLauncher } from "../../components/custom-study-launcher";
import { emptyFilteredDeckApi, rebuildFilteredDeckApi } from "../../lib/filtered-deck-client";
import {
  getHttpErrorStatus,
  isStaleBaseRevisionError,
  isStaleRevisionResponse,
} from "../../lib/http-error";
import {
  readLastActiveStudyTargetFromStorage,
  writeLastActiveStudyTarget,
} from "../../lib/last-active-study";
import { useSignedMediaUrlRefresh } from "../../lib/media-capability-refresh";
import {
  checkCollectionNoteDuplicateApi,
  extractOrphanedCardsForEditor,
  fetchCollectionNoteDetailApi,
  NOTE_EDITOR_CUSTOM_FIELD_EDITORS,
  patchCollectionNoteApi,
  resolveCollectionMediaUrls,
  uploadCollectionMediaFile,
} from "../../lib/note-editor-client";
import { createOperationId } from "../../lib/operation-id";
import { formatPageTitle } from "../../lib/page-title";
import { formatUndoneMessage } from "../../lib/study-undo-message";
import { getStudySessionFn } from "../../server/collection-fns";
import type {
  CollectionOverviewData,
  NoteDetailData,
  RateStudyCardData,
  RevealStudyCardData,
  StudyCardActionData,
  StudyCardInfoData,
  StudySessionData,
  StudyUndoEntry,
  UndoStudyActionData,
} from "../../server/runtime-registry";

const STUDY_UNDO_STACK_LIMIT = 30;
const CARD_NOT_DUE_MESSAGE = "This card is no longer due.";
const STALE_COLLECTION_MESSAGE = "Your Collection changed elsewhere. Please try again.";
const STALE_SESSION_REFRESHED_MESSAGE =
  "Your Collection changed elsewhere. Your session has been refreshed.";
const STALE_NOTE_CHANGED_MESSAGE =
  "This Note changed elsewhere. Close and reopen the editor to load the latest version.";
const STALE_NOTE_MISSING_MESSAGE =
  "This Note was moved to Trash or removed elsewhere. Close the editor to continue.";

function maxRevision(a: number | undefined, b: number | undefined): number | undefined {
  return a !== undefined && b !== undefined ? Math.max(a, b) : (a ?? b);
}

function isSameActiveCard(previous: StudySessionData | null, next: StudySessionData): boolean {
  const previousCard = previous?.card;
  return Boolean(
    previousCard &&
      next.status === "active" &&
      next.card?.cardId === previousCard.cardId &&
      next.card?.seed === previousCard.seed,
  );
}

function hasNoteContentChanged(previous: NoteDetailData, current: NoteDetailData): boolean {
  if (previous.note.noteTypeId !== current.note.noteTypeId) {
    return true;
  }
  const prevFields = previous.note.fields;
  const nextFields = current.note.fields;
  const prevKeys = Object.keys(prevFields);
  const nextKeys = Object.keys(nextFields);
  if (prevKeys.length !== nextKeys.length) {
    return true;
  }
  for (const key of prevKeys) {
    if (!Object.hasOwn(nextFields, key) || prevFields[key] !== nextFields[key]) {
      return true;
    }
  }
  if (previous.note.tags.length !== current.note.tags.length) {
    return true;
  }
  return previous.note.tags.some((tag, index) => tag !== current.note.tags[index]);
}

type StaleSessionReason =
  | { readonly kind: "card_not_due" }
  | { readonly kind: "rate"; readonly cardId: string }
  | { readonly kind: "action" }
  | { readonly kind: "undo" };

function admittedCardIdForStaleRecovery(
  current: StudySessionData,
  reason: StaleSessionReason,
): string | undefined {
  switch (reason.kind) {
    case "rate":
      return reason.cardId;
    case "action":
      return current.card?.cardId;
    case "card_not_due":
    case "undo":
      return undefined;
    default: {
      const exhaustive: never = reason;
      throw new Error(`Unhandled stale session reason: ${String(exhaustive)}`);
    }
  }
}

const ACTION_TOAST_MESSAGES: Readonly<Record<ActiveReviewCardAction, string>> = {
  bury_card: "Buried Card until tomorrow.",
  bury_note: "Buried Note's Cards until tomorrow.",
  suspend_card: "Suspended Card.",
  suspend_note: "Suspended all Cards for this Note.",
  trash_note: "Moved Note to Trash.",
};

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

  const [session, setSession] = useState<StudySessionData | null>(initialSession);
  const [reveal, setReveal] = useState<RevealStudyCardData | null>(null);
  const [undoStack, setUndoStack] = useState<readonly StudyUndoEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<ActiveReviewToast | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState<ActiveReviewLiveAnnouncement | null>(
    null,
  );
  const liveAnnouncementSeqRef = useRef(0);
  const [cardInfoOpen, setCardInfoOpen] = useState(false);
  const [cardInfo, setCardInfo] = useState<CardInfoDetails | null>(null);
  const [cardInfoLoading, setCardInfoLoading] = useState(false);
  const [cardInfoError, setCardInfoError] = useState<string | null>(null);

  // Edit-in-Review drawer/sheet state (never resets study session or undoStack)
  const [editNoteOpen, setEditNoteOpen] = useState(false);
  const [editNoteDetail, setEditNoteDetail] = useState<NoteDetailData | null>(null);
  const [editNoteLoading, setEditNoteLoading] = useState(false);
  const [editNoteError, setEditNoteError] = useState<string | null>(null);
  const [customStudyOpen, setCustomStudyOpen] = useState(false);

  const sessionKeyRef = useRef<string | null>(
    initialSession
      ? `${initialSession.scope}:${initialSession.filteredDeckId ?? initialSession.deckId}`
      : null,
  );
  const lastSubmittedAnswerRef = useRef<string | undefined>(undefined);

  // Sync loader data when route search/deckId/filteredDeckId changes
  useEffect(() => {
    setSession(initialSession);
    setReveal(null);
    setToast(null);
    setCardInfoOpen(false);
    setCardInfo(null);
    setEditNoteOpen(false);
    setEditNoteDetail(null);
    setEditNoteError(null);
    lastSubmittedAnswerRef.current = undefined;
    const nextKey = initialSession
      ? `${initialSession.scope}:${initialSession.filteredDeckId ?? initialSession.deckId}`
      : null;
    if (sessionKeyRef.current !== nextKey) {
      sessionKeyRef.current = nextKey;
      setUndoStack([]);
    }
  }, [initialSession]);

  // Keep document.title in sync if Custom Study switches the active Deck in-page.
  useEffect(() => {
    const nextTitle = getStudyPageTitle(session, true);
    if (typeof document !== "undefined" && document.title !== nextTitle) {
      document.title = nextTitle;
    }
  }, [session]);

  const announce = useCallback((message: string) => {
    liveAnnouncementSeqRef.current += 1;
    setLiveAnnouncement({ id: liveAnnouncementSeqRef.current, message });
  }, []);

  const showInfoToast = useCallback(
    (idPrefix: string, message: string, options?: { readonly canUndo?: boolean }) => {
      announce(message);
      setToast({
        id: `${idPrefix}-${Date.now()}`,
        message,
        tone: "info",
        ...(options?.canUndo !== undefined ? { canUndo: options.canUndo } : {}),
      });
    },
    [announce],
  );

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

  const pushUndoEntry = useCallback((entry: StudyUndoEntry) => {
    setUndoStack((prev) => [...prev, entry].slice(-STUDY_UNDO_STACK_LIMIT));
  }, []);

  const handleExit = useCallback(() => {
    setDistractionFree(false);
    void refreshOverview();
    void navigate({ to: "/app" });
  }, [navigate, refreshOverview, setDistractionFree]);

  const getSessionTargetBody = useCallback((current: StudySessionData) => {
    if (current.scope === "filtered_deck" && current.filteredDeckId) {
      return { filteredDeckId: current.filteredDeckId };
    }
    return { deckId: current.deckId };
  }, []);

  const clearReveal = useCallback(() => {
    setReveal(null);
    lastSubmittedAnswerRef.current = undefined;
  }, []);

  const fetchSessionForTarget = useCallback(
    async (
      current: StudySessionData,
      options?: {
        readonly studyEarly?: boolean;
        readonly overrideDeckId?: string;
        readonly admittedCardId?: string;
        readonly preferredCardId?: string;
      },
    ): Promise<StudySessionData> => {
      const params = new URLSearchParams();
      if (options?.overrideDeckId) {
        params.set("deckId", options.overrideDeckId);
      } else if (current.scope === "filtered_deck" && current.filteredDeckId) {
        params.set("filteredDeckId", current.filteredDeckId);
      } else {
        params.set("deckId", current.deckId);
      }
      if (options?.studyEarly ?? current.studyEarly) {
        params.set("studyEarly", "1");
      }
      if (options?.admittedCardId) {
        params.set("admittedCardId", options.admittedCardId);
      }
      if (options?.preferredCardId) {
        params.set("cardId", options.preferredCardId);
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
      return body.session;
    },
    [],
  );

  const refreshRevealedCard = useCallback(
    async (nextSession: StudySessionData, existingAttemptId: string | null): Promise<void> => {
      if (!nextSession.card) {
        clearReveal();
        return;
      }
      try {
        const revealResponse = await fetch("/api/study/reveal", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            ...getSessionTargetBody(nextSession),
            cardId: nextSession.card.cardId,
            seed: nextSession.card.seed,
            submittedAnswer: lastSubmittedAnswerRef.current,
            refreshOnly: true,
            existingAttemptId,
          }),
        });
        const revealBody = (await revealResponse.json().catch(() => null)) as {
          reveal?: RevealStudyCardData;
        } | null;
        if (revealResponse.ok && revealBody?.reveal) {
          setReveal(revealBody.reveal);
          const revealRevision = revealBody.reveal.collectionRevision;
          if (revealRevision !== undefined) {
            setSession((prev) =>
              prev
                ? {
                    ...prev,
                    collectionRevision: maxRevision(prev.collectionRevision, revealRevision),
                  }
                : prev,
            );
          }
          return;
        }
      } catch {
        // Fall through to clearing the reveal so stale previews cannot be rated.
      }
      clearReveal();
    },
    [clearReveal, getSessionTargetBody],
  );

  const recoverStaleSession = useCallback(
    async (current: StudySessionData, reason: StaleSessionReason): Promise<void> => {
      const admittedCardId = admittedCardIdForStaleRecovery(current, reason);
      const nextSession = await fetchSessionForTarget(
        current,
        admittedCardId ? { admittedCardId } : undefined,
      );
      setSession(nextSession);

      const previousCard = current.card;
      const sameCard = isSameActiveCard(current, nextSession);
      const wasRevealed = Boolean(previousCard && reveal && reveal.cardId === previousCard.cardId);

      const refreshOrClearReveal = async () => {
        if (sameCard && wasRevealed) {
          await refreshRevealedCard(nextSession, reveal?.attemptId ?? null);
        } else {
          clearReveal();
        }
      };

      switch (reason.kind) {
        case "card_not_due":
          clearReveal();
          showInfoToast("stale", CARD_NOT_DUE_MESSAGE, { canUndo: false });
          return;
        case "rate":
          if (nextSession.status !== "active" || nextSession.card?.cardId !== reason.cardId) {
            clearReveal();
            showInfoToast("stale", CARD_NOT_DUE_MESSAGE, { canUndo: false });
            return;
          }
          await refreshOrClearReveal();
          showInfoToast(
            "stale",
            sameCard ? STALE_COLLECTION_MESSAGE : STALE_SESSION_REFRESHED_MESSAGE,
            { canUndo: false },
          );
          return;
        case "action":
          await refreshOrClearReveal();
          showInfoToast(
            "stale",
            sameCard ? STALE_COLLECTION_MESSAGE : STALE_SESSION_REFRESHED_MESSAGE,
            { canUndo: false },
          );
          return;
        case "undo":
          await refreshOrClearReveal();
          showInfoToast("stale", STALE_COLLECTION_MESSAGE, { canUndo: false });
          return;
        default: {
          const exhaustive: never = reason;
          throw new Error(`Unhandled stale session reason: ${String(exhaustive)}`);
        }
      }
    },
    [clearReveal, fetchSessionForTarget, refreshRevealedCard, reveal, showInfoToast],
  );

  const observedRevision = maxRevision(session?.collectionRevision, overview?.collection.revision);

  const handleReveal = useCallback(
    async (input: { readonly cardId: string; readonly submittedAnswer?: string }) => {
      if (!session) {
        return;
      }
      lastSubmittedAnswerRef.current = input.submittedAnswer;
      setBusy(true);
      try {
        const response = await fetch("/api/study/reveal", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            ...getSessionTargetBody(session),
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
        const revealRevision = body.reveal.collectionRevision;
        if (revealRevision !== undefined) {
          setSession((prev) => (prev ? { ...prev, collectionRevision: revealRevision } : prev));
        }
        if (body.reveal.gradingResult) {
          const grading = body.reveal.gradingResult;
          if (grading.passed) {
            announce("Answer revealed. Type-in exact match.");
          } else {
            const submitted = grading.submitted.trim() || "(empty)";
            const expected = grading.expected.trim();
            announce(
              `Answer revealed. Type-in mismatch: typed "${submitted}", expected "${expected}".`,
            );
          }
        } else {
          announce("Answer revealed.");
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
    [session, getSessionTargetBody, announce],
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
            ...getSessionTargetBody(session),
            cardId: input.cardId,
            rating: input.rating,
            durationMs: input.durationMs,
            attemptId: input.attemptId,
            studyEarly: session.studyEarly,
            baseRevision: observedRevision,
            operationId: createOperationId(),
          }),
        });
        const body = (await response.json().catch(() => null)) as {
          rate?: RateStudyCardData;
          error?: string;
          code?: string;
        } | null;

        if (response.status === 409 && body?.code === "CARD_NOT_ELIGIBLE") {
          // A stale tab: another tab or device already answered this Card. Not an error, and
          // nothing was recorded, so there is nothing to undo.
          await recoverStaleSession(session, { kind: "card_not_due" });
          return;
        }

        if (isStaleRevisionResponse(response, body)) {
          // Collection changed elsewhere after this tab loaded or revealed the Card; refresh
          // the session (and reveal, if still on the same Card) so the User can retry.
          await recoverStaleSession(session, { kind: "rate", cardId: input.cardId });
          return;
        }

        if (!response.ok || !body?.rate) {
          throw new Error(body?.error ?? "Could not record Review.");
        }

        const rateData = body.rate;
        const intervalLabel = reveal?.ratingPreviews[input.rating]?.label;
        pushUndoEntry(rateData.undoEntry);
        setSession(rateData.nextSession);
        clearReveal();
        const ratingMessage = intervalLabel
          ? `Rated ${RATING_LABELS[input.rating]}. Next interval: ${intervalLabel}.`
          : `Rated ${RATING_LABELS[input.rating]}.`;

        if (rateData.leechTriggered) {
          announce(ratingMessage);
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
          const siblingMessage = `Buried ${count} sibling ${count === 1 ? "Card" : "Cards"} until tomorrow.`;
          announce(`${ratingMessage} ${siblingMessage}`);
          setToast({
            id: `sib-${Date.now()}`,
            message: siblingMessage,
            tone: "info",
            canUndo: false,
          });
        } else {
          announce(ratingMessage);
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
    [
      session,
      getSessionTargetBody,
      observedRevision,
      pushUndoEntry,
      recoverStaleSession,
      clearReveal,
      reveal,
      announce,
    ],
  );

  const runStudyCardAction = useCallback(
    async (options: {
      readonly payload:
        | { readonly action: ActiveReviewCardAction }
        | { readonly action: "set_due_date"; readonly setDueDate: SetDueDateDialogSubmitPayload }
        | { readonly action: "reset_card"; readonly resetCard: ResetCardsDialogSubmitPayload };
      readonly toastIdPrefix: string;
      readonly toastMessage: string;
      readonly fallbackError: string;
    }) => {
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
            ...getSessionTargetBody(session),
            cardId: session.card.cardId,
            ...options.payload,
            studyEarly: session.studyEarly,
            baseRevision: observedRevision,
            operationId: createOperationId(),
          }),
        });
        const body = (await response.json().catch(() => null)) as {
          result?: StudyCardActionData;
          error?: string;
          code?: string;
        } | null;

        if (isStaleRevisionResponse(response, body)) {
          await recoverStaleSession(session, { kind: "action" });
          return;
        }

        if (!response.ok || !body?.result) {
          throw new Error(body?.error ?? options.fallbackError);
        }

        pushUndoEntry(body.result.undoEntry);
        setSession(body.result.nextSession);
        clearReveal();
        showInfoToast(options.toastIdPrefix, options.toastMessage, { canUndo: true });
      } catch (error) {
        setToast({
          id: `err-${Date.now()}`,
          message: error instanceof Error ? error.message : options.fallbackError,
          tone: "error",
        });
      } finally {
        setBusy(false);
      }
    },
    [
      session,
      getSessionTargetBody,
      observedRevision,
      pushUndoEntry,
      recoverStaleSession,
      clearReveal,
      showInfoToast,
    ],
  );

  const handleCardAction = useCallback(
    (action: ActiveReviewCardAction) =>
      runStudyCardAction({
        payload: { action },
        toastIdPrefix: "act",
        toastMessage: ACTION_TOAST_MESSAGES[action],
        fallbackError: "Could not apply Card action.",
      }),
    [runStudyCardAction],
  );

  const handleSetDueDate = useCallback(
    (payload: SetDueDateDialogSubmitPayload) =>
      runStudyCardAction({
        payload: { action: "set_due_date", setDueDate: payload },
        toastIdPrefix: "due",
        toastMessage: "Updated Card due date.",
        fallbackError: "Could not set Card due date.",
      }),
    [runStudyCardAction],
  );

  const handleResetCard = useCallback(
    (payload: ResetCardsDialogSubmitPayload) =>
      runStudyCardAction({
        payload: { action: "reset_card", resetCard: payload },
        toastIdPrefix: "reset",
        toastMessage: "Reset Card to New.",
        fallbackError: "Could not reset Card.",
      }),
    [runStudyCardAction],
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
          ...getSessionTargetBody(session),
          entry: topEntry,
          studyEarly: session.studyEarly,
          baseRevision: observedRevision,
          operationId: createOperationId(),
        }),
      });
      const body = (await response.json().catch(() => null)) as {
        undo?: UndoStudyActionData;
        error?: string;
        code?: string;
      } | null;

      if (isStaleRevisionResponse(response, body)) {
        await recoverStaleSession(session, { kind: "undo" });
        return;
      }

      if (!response.ok || !body?.undo) {
        throw new Error(body?.error ?? "Could not undo last action.");
      }

      setUndoStack((prev) => prev.slice(0, -1));
      setSession(body.undo.nextSession);
      clearReveal();
      showInfoToast("undo", formatUndoneMessage(topEntry.label), { canUndo: false });
    } catch (error) {
      setToast({
        id: `err-${Date.now()}`,
        message: error instanceof Error ? error.message : "Could not undo last action.",
        tone: "error",
      });
    } finally {
      setBusy(false);
    }
  }, [
    session,
    getSessionTargetBody,
    observedRevision,
    undoStack,
    recoverStaleSession,
    clearReveal,
    showInfoToast,
  ]);

  const fetchStudySession = useCallback(
    async (studyEarly: boolean, overrideDeckId?: string) => {
      if (!session) {
        return;
      }
      setBusy(true);
      try {
        const nextSession = await fetchSessionForTarget(session, { studyEarly, overrideDeckId });
        setSession(nextSession);
        clearReveal();
        setToast((prev) => (prev?.id.startsWith("stale-") ? null : prev));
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
    [session, fetchSessionForTarget, clearReveal],
  );

  const refreshCaughtUpAfterStale = useCallback(
    async (current: StudySessionData): Promise<void> => {
      const [, nextSession] = await Promise.all([
        refreshOverview().catch(() => null),
        fetchSessionForTarget(current).catch(() => null),
      ]);
      if (nextSession) {
        setSession((prev) => {
          if (!prev) {
            return prev;
          }
          // Keep the caught-up view mounted so the stale-revision notice stays visible.
          if (nextSession.status === "caught_up") {
            return nextSession;
          }
          return {
            ...prev,
            collectionRevision: maxRevision(
              prev.collectionRevision,
              nextSession.collectionRevision,
            ),
          };
        });
      }
    },
    [fetchSessionForTarget, refreshOverview],
  );

  const handleUnburyFromCaughtUp = useCallback(async () => {
    if (!session) {
      return;
    }
    setBusy(true);
    try {
      const response = await fetch(
        `/api/collection/decks/${encodeURIComponent(session.deckId)}/unbury`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            baseRevision: observedRevision,
            operationId: createOperationId(),
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as {
        unburiedCardIds?: readonly string[];
        overview?: CollectionOverviewData;
        code?: string;
        error?: string;
      } | null;
      if (isStaleRevisionResponse(response, body)) {
        await refreshCaughtUpAfterStale(session);
        showInfoToast("stale", STALE_COLLECTION_MESSAGE, { canUndo: false });
        return;
      }
      if (!response.ok) {
        throw new Error(body?.error ?? "Could not unbury Cards.");
      }
      if (body?.overview) {
        setOverview(body.overview);
      }
      const count = body?.unburiedCardIds?.length ?? 0;
      const message =
        count > 0
          ? `Unburied ${count} ${count === 1 ? "Card" : "Cards"}. Click Study Now to continue.`
          : "No buried Cards to unbury.";
      showInfoToast("unbury", message);
    } catch (error) {
      setToast({
        id: `err-${Date.now()}`,
        message: error instanceof Error ? error.message : "Could not unbury Cards.",
        tone: "error",
      });
    } finally {
      setBusy(false);
    }
  }, [observedRevision, refreshCaughtUpAfterStale, session, setOverview, showInfoToast]);

  const patchCaughtUpDeck = useCallback(
    async (
      overrides: DeckOverrides,
      fallbackError: string,
      successToast: { readonly idPrefix: string; readonly message: string },
    ) => {
      if (!session) {
        return;
      }
      setBusy(true);
      try {
        const response = await fetch(
          `/api/collection/decks/${encodeURIComponent(session.deckId)}`,
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({
              overrides,
              baseRevision: observedRevision,
              operationId: createOperationId(),
            }),
          },
        );
        const body = (await response.json().catch(() => null)) as {
          overview?: CollectionOverviewData;
          code?: string;
          error?: string;
        } | null;
        if (isStaleRevisionResponse(response, body)) {
          await refreshCaughtUpAfterStale(session);
          throw new Error(STALE_COLLECTION_MESSAGE);
        }
        if (!response.ok) {
          throw new Error(body?.error ?? fallbackError);
        }
        if (body?.overview) {
          setOverview(body.overview);
        }
        showInfoToast(successToast.idPrefix, successToast.message);
      } finally {
        setBusy(false);
      }
    },
    [observedRevision, refreshCaughtUpAfterStale, session, setOverview, showInfoToast],
  );

  const handleSaveTodayLimitsFromCaughtUp = useCallback(
    async ({
      newPerDay,
      reviewsPerDay,
    }: {
      readonly newPerDay: number | null;
      readonly reviewsPerDay: number | null;
    }) => {
      if (!session) {
        return;
      }
      const studyDay = overview?.studyDay ?? session.studyDay;
      await patchCaughtUpDeck(
        {
          todayDailyLimits: {
            ...(newPerDay !== null ? { newPerDay } : {}),
            ...(reviewsPerDay !== null ? { reviewsPerDay } : {}),
            studyDay,
          },
        },
        "Could not save today's daily limits.",
        { idPrefix: "limits", message: `Updated today-only limits for ${studyDay}.` },
      );
    },
    [overview?.studyDay, patchCaughtUpDeck, session],
  );

  const handleClearTodayLimitsFromCaughtUp = useCallback(async () => {
    await patchCaughtUpDeck({ todayDailyLimits: null }, "Could not reset today's daily limits.", {
      idPrefix: "limits-clear",
      message: "Reset today-only daily limits.",
    });
  }, [patchCaughtUpDeck]);

  const handleSaveExamDeadlineFromCaughtUp = useCallback(
    async (examDeadline: ExamDeadline | null) => {
      await patchCaughtUpDeck({ examDeadline }, "Could not save Exam Deadline.", {
        idPrefix: "exam",
        message: examDeadline
          ? `Saved Exam Deadline (${examDeadline.targetDate}).`
          : "Removed Exam Deadline.",
      });
    },
    [patchCaughtUpDeck],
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

  const handleOpenEditNote = useCallback(() => {
    const activeNoteId = session?.card?.noteId;
    if (!activeNoteId) {
      return;
    }
    setEditNoteOpen(true);
    setEditNoteLoading(true);
    setEditNoteError(null);
    setEditNoteDetail(null);
    void fetch(`/api/collection/notes/${encodeURIComponent(activeNoteId)}`, {
      credentials: "same-origin",
    })
      .then(async (response) => {
        const body = (await response.json().catch(() => null)) as {
          noteDetail?: NoteDetailData;
          error?: string;
        } | null;
        if (!response.ok || !body?.noteDetail) {
          throw new Error(body?.error ?? "Could not load Note for editing.");
        }
        setEditNoteDetail(body.noteDetail);
      })
      .catch((error: unknown) => {
        setEditNoteError(
          error instanceof Error ? error.message : "Could not load Note for editing.",
        );
      })
      .finally(() => {
        setEditNoteLoading(false);
      });
  }, [session]);

  const handleUploadMediaInReview = useCallback((file: File) => {
    return uploadCollectionMediaFile(file, {
      onRevisionChange: (revision) => {
        setEditNoteDetail((prev) => (prev ? { ...prev, revision } : prev));
      },
    });
  }, []);

  const commitSessionAndSyncReveal = useCallback(
    async (
      nextSession: StudySessionData,
      sameCard: boolean,
      wasRevealed: boolean,
      existingAttemptId: string | null,
    ): Promise<void> => {
      setSession(nextSession);
      if (sameCard && wasRevealed && nextSession.card) {
        await refreshRevealedCard(nextSession, existingAttemptId);
      } else if (!sameCard) {
        clearReveal();
      }
    },
    [clearReveal, refreshRevealedCard],
  );

  const handleSaveEditInReview = useCallback(
    async (payload: NoteEditorSubmitPayload): Promise<NoteEditorSubmitResult> => {
      if (!editNoteDetail) {
        throw new Error("No active Note to save.");
      }

      const targetSession = session;
      const activeCardId = targetSession?.card?.cardId ?? null;
      const wasRevealed = Boolean(activeCardId && reveal && reveal.cardId === activeCardId);
      const existingAttemptId = wasRevealed ? (reveal?.attemptId ?? null) : null;
      const defaultDeckId =
        targetSession?.card?.noteId === editNoteDetail.note.id
          ? targetSession.card.homeDeckId
          : (editNoteDetail.cards.find((c) => c.trashedAt === null)?.deckId ?? payload.deckId);

      let patchResult: Awaited<ReturnType<typeof patchCollectionNoteApi>>;
      try {
        patchResult = await patchCollectionNoteApi({
          noteId: editNoteDetail.note.id,
          fields: payload.fields,
          tags: payload.tags,
          defaultDeckId,
          confirmOrphanCards: payload.confirmOrphanCards,
          baseRevision: editNoteDetail.revision,
        });
      } catch (error) {
        if (!isStaleBaseRevisionError(error)) {
          throw error;
        }

        const [detailResult, , nextSession] = await Promise.all([
          fetchCollectionNoteDetailApi(editNoteDetail.note.id),
          refreshOverview().catch(() => null),
          targetSession
            ? fetchSessionForTarget(
                targetSession,
                activeCardId ? { admittedCardId: activeCardId } : undefined,
              ).catch(() => null)
            : Promise.resolve(null),
        ]);

        if (nextSession) {
          await commitSessionAndSyncReveal(
            nextSession,
            isSameActiveCard(targetSession, nextSession),
            wasRevealed,
            existingAttemptId,
          );
        }

        if (
          detailResult.status === "not_found" ||
          (detailResult.status === "ok" && detailResult.noteDetail.note.trashedAt !== null)
        ) {
          throw new Error(STALE_NOTE_MISSING_MESSAGE);
        }
        if (detailResult.status === "error") {
          throw new Error(STALE_COLLECTION_MESSAGE);
        }
        if (hasNoteContentChanged(editNoteDetail, detailResult.noteDetail)) {
          throw new Error(STALE_NOTE_CHANGED_MESSAGE);
        }

        setEditNoteDetail(detailResult.noteDetail);
        throw new Error(STALE_COLLECTION_MESSAGE);
      }

      if (patchResult.status === "orphan_confirmation_required") {
        return patchResult;
      }

      if (patchResult.overview) {
        setOverview(patchResult.overview);
      } else {
        void refreshOverview();
      }

      let stayedOnSameCard = false;
      let nextSessionStatus: StudySessionData["status"] | null = null;
      if (targetSession) {
        let nextSession: StudySessionData;
        try {
          nextSession = await fetchSessionForTarget(
            targetSession,
            activeCardId ? { preferredCardId: activeCardId } : undefined,
          );
        } catch (error) {
          throw new Error(
            error instanceof Error
              ? error.message
              : "Saved Note, but could not refresh study session.",
          );
        }
        nextSessionStatus = nextSession.status;
        stayedOnSameCard = Boolean(
          activeCardId &&
            nextSession.status === "active" &&
            nextSession.card?.cardId === activeCardId,
        );

        await commitSessionAndSyncReveal(
          nextSession,
          stayedOnSameCard,
          wasRevealed,
          existingAttemptId,
        );
      }

      setEditNoteOpen(false);
      setEditNoteDetail(null);

      const activeCardOrphaned = Boolean(
        activeCardId &&
          patchResult.noteDetail?.cards.some(
            (c) => c.id === activeCardId && c.trashedAt !== null && c.trashReason === "orphan",
          ),
      );
      const message = stayedOnSameCard
        ? "Saved Note changes."
        : activeCardOrphaned
          ? nextSessionStatus === "active"
            ? "Saved Note. Orphaned Card moved to Trash; advanced to next due Card."
            : "Saved Note. Orphaned Card moved to Trash."
          : "Saved Note changes.";
      showInfoToast("edit", message, { canUndo: false });

      return {
        status: "saved",
        noteId: editNoteDetail.note.id,
        cardCount: patchResult.noteDetail?.cards.filter((c) => c.trashedAt === null).length ?? 0,
      };
    },
    [
      session,
      editNoteDetail,
      reveal,
      setOverview,
      refreshOverview,
      fetchSessionForTarget,
      commitSessionAndSyncReveal,
      showInfoToast,
    ],
  );

  const runCaughtUpFilteredDeckAction = useCallback(
    async (
      run: (filteredDeckId: string, baseRevision: number | null) => Promise<void>,
      fallbackError: string,
    ) => {
      if (!session?.filteredDeckId) {
        return;
      }
      setBusy(true);
      try {
        await run(session.filteredDeckId, observedRevision ?? null);
      } catch (error) {
        if (isStaleBaseRevisionError(error)) {
          await refreshCaughtUpAfterStale(session);
          showInfoToast("stale", STALE_COLLECTION_MESSAGE, { canUndo: false });
          return;
        }
        setToast({
          id: `err-${Date.now()}`,
          message: error instanceof Error ? error.message : fallbackError,
          tone: "error",
        });
      } finally {
        setBusy(false);
      }
    },
    [observedRevision, refreshCaughtUpAfterStale, session, showInfoToast],
  );

  const handleRebuildActiveFilteredDeck = useCallback(
    () =>
      runCaughtUpFilteredDeckAction(async (filteredDeckId, baseRevision) => {
        const res = await rebuildFilteredDeckApi(filteredDeckId, baseRevision);
        if (res.overview) {
          setOverview(res.overview);
        }
        showInfoToast(
          "rebuild",
          `Rebuilt Filtered Deck (${res.pulledCount} ${res.pulledCount === 1 ? "Card" : "Cards"}).`,
          { canUndo: false },
        );
        await fetchStudySession(false);
      }, "Could not rebuild Filtered Deck."),
    [fetchStudySession, runCaughtUpFilteredDeckAction, setOverview, showInfoToast],
  );

  const handleEmptyActiveFilteredDeck = useCallback(
    () =>
      runCaughtUpFilteredDeckAction(async (filteredDeckId, baseRevision) => {
        const res = await emptyFilteredDeckApi(filteredDeckId, baseRevision);
        if (res.overview) {
          setOverview(res.overview);
        }
        showInfoToast(
          "empty",
          `Returned ${res.returnedCount} ${res.returnedCount === 1 ? "Card" : "Cards"} to Home Decks.`,
        );
        await fetchStudySession(false);
      }, "Could not empty Filtered Deck."),
    [fetchStudySession, runCaughtUpFilteredDeckAction, setOverview, showInfoToast],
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
            await fetchStudySession(false, updatedDeckId);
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
              onClick={() => void handleUndo()}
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
        onStudyNow={() => void fetchStudySession(false)}
        onBackToDecks={handleExit}
        onAddNote={() => openAddNote({ deckId: session.deckId })}
        onUndo={topUndo ? () => void handleUndo() : undefined}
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
        liveAnnouncement={liveAnnouncement}
        showRemainingCounts={studyPrefs.showRemainingCounts}
        showNextIntervals={studyPrefs.showNextIntervals}
        defaultShowReviewTimer={studyPrefs.showReviewTimer}
        swipeGesturesEnabled={studyPrefs.swipeGesturesEnabled}
        wakeLockEnabled={studyPrefs.wakeLockEnabled}
        cardInfoOpen={cardInfoOpen}
        cardInfo={cardInfo}
        cardInfoLoading={cardInfoLoading}
        cardInfoError={cardInfoError}
        editNoteOpen={editNoteOpen}
        allowedMediaOrigin={allowedMediaOrigin}
        mediaUrls={activeMediaUrls}
        caughtUpContent={caughtUpDeckOverviewContent}
        onExit={handleExit}
        onReveal={handleReveal}
        onRate={handleRate}
        onCardAction={handleCardAction}
        onSetDueDate={handleSetDueDate}
        onResetCard={handleResetCard}
        onUndo={handleUndo}
        onStudyEarly={() => fetchStudySession(true)}
        onWaitingDueReached={() => fetchStudySession(false)}
        onOpenCardInfo={handleOpenCardInfo}
        onCloseCardInfo={() => setCardInfoOpen(false)}
        onEditNote={handleOpenEditNote}
        onDismissToast={() => setToast(null)}
        onAddNote={() => openAddNote({ deckId: session.deckId })}
        onMediaError={() => {
          setToast({
            id: `media-err-${Date.now()}`,
            message: "A media asset on this Card failed to load.",
            tone: "error",
          });
        }}
        onRegisterContextualActions={setContextualPaletteActions}
      />

      <EditNoteDrawer open={editNoteOpen} onClose={() => setEditNoteOpen(false)}>
        {editNoteLoading ? (
          <div className="flex flex-1 items-center justify-center py-12 text-sm text-muted-foreground">
            Loading Note...
          </div>
        ) : editNoteError ? (
          <div role="alert" className="space-y-3 py-4 text-sm text-destructive-text">
            <p>{editNoteError}</p>
            <button
              type="button"
              onClick={() => setEditNoteOpen(false)}
              className="rounded-md border border-input bg-background px-3 py-1.5 text-foreground"
            >
              Close
            </button>
          </div>
        ) : editNoteDetail ? (
          <NoteEditor
            mode="edit"
            layout="stacked"
            heading="Edit Note"
            subtitle="Changes save immediately and refresh your active Card without resetting this study session."
            submitLabel="Save Note"
            closeLabel="Cancel"
            noteTypes={[editNoteDetail.noteType]}
            decks={editDeckOptions}
            existingTags={overview?.tags ?? []}
            customFieldEditors={NOTE_EDITOR_CUSTOM_FIELD_EDITORS}
            allowedMediaOrigin={allowedMediaOrigin}
            initialMediaUrls={activeMediaUrls}
            initialMediaMimeTypes={activeMediaMimeTypes}
            initialNote={{
              id: editNoteDetail.note.id,
              noteTypeId: editNoteDetail.note.noteTypeId,
              deckId: session.card?.homeDeckId ?? editNoteDetail.cards[0]?.deckId,
              fields: editNoteDetail.note.fields,
              tags: editNoteDetail.note.tags,
              orphanedCards: extractOrphanedCardsForEditor(editNoteDetail),
            }}
            onCheckDuplicate={checkCollectionNoteDuplicateApi}
            onUploadMedia={handleUploadMediaInReview}
            onResolveMediaUrls={resolveCollectionMediaUrls}
            onSubmit={handleSaveEditInReview}
            onClose={() => setEditNoteOpen(false)}
          />
        ) : null}
      </EditNoteDrawer>
      <CustomStudyLauncher
        open={customStudyOpen}
        overview={overview}
        initialDeckId={session.scope === "deck" ? session.deckId : null}
        onClose={() => setCustomStudyOpen(false)}
        onLimitsUpdated={async (updatedDeckId) => {
          await fetchStudySession(false, updatedDeckId);
        }}
      />
    </>
  );
}
