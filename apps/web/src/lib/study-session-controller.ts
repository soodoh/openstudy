import { RATING_LABELS, type ReviewRating } from "@openstudy/domain";
import type {
  ActiveReviewToast,
  NoteEditorSubmitPayload,
  NoteEditorSubmitResult,
} from "@openstudy/ui";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type {
  CollectionOverviewData,
  NoteDetailData,
  RevealStudyCardData,
  StudyCardInfoData,
  StudySessionData,
  StudyUndoEntry,
} from "../server/runtime-registry";
import { ApiError, isStaleBaseRevisionError } from "./http-error";
import type { PatchCollectionNoteResult } from "./note-editor-client";
import { createOperationId as defaultCreateOperationId } from "./operation-id";
import {
  httpStudySessionTransport,
  type StudyCardActionInput,
  type StudySessionTarget,
  type StudySessionTransport,
} from "./study-client";

export const STUDY_UNDO_STACK_LIMIT = 30;

const CARD_NOT_DUE_MESSAGE = "This card is no longer due.";
const STALE_COLLECTION_MESSAGE = "Your Collection changed elsewhere. Please try again.";
const STALE_SESSION_REFRESHED_MESSAGE =
  "Your Collection changed elsewhere. Your session has been refreshed.";
const STALE_NOTE_CHANGED_MESSAGE =
  "This Note changed elsewhere. Close and reopen the editor to load the latest version.";
const STALE_NOTE_MISSING_MESSAGE =
  "This Note was moved to Trash or removed elsewhere. Close the editor to continue.";

export interface StudyAnnouncement {
  readonly id: number;
  readonly message: string;
}

export interface StudySessionSnapshot {
  readonly session: StudySessionData | null;
  readonly reveal: RevealStudyCardData | null;
  readonly undoStack: readonly StudyUndoEntry[];
  readonly busy: boolean;
  readonly toast: ActiveReviewToast | null;
  readonly announcement: StudyAnnouncement | null;
  readonly cardInfo: {
    readonly open: boolean;
    readonly data: StudyCardInfoData | null;
    readonly loading: boolean;
    readonly error: string | null;
  };
  readonly editNote: {
    readonly open: boolean;
    readonly detail: NoteDetailData | null;
    readonly loading: boolean;
    readonly error: string | null;
  };
  readonly observedRevision: number | undefined;
}

export interface StudySessionController {
  getSnapshot(): StudySessionSnapshot;
  subscribe(listener: () => void): () => void;
  syncRouteSession(initialSession: StudySessionData | null): void;
  syncOverviewRevision(revision: number | undefined): void;
  dispose(): void;
  reveal(input: { readonly cardId: string; readonly submittedAnswer?: string }): Promise<void>;
  rate(input: {
    readonly cardId: string;
    readonly rating: ReviewRating;
    readonly durationMs: number;
    readonly attemptId: string | null;
  }): Promise<void>;
  applyCardAction(input: StudyCardActionInput): Promise<void>;
  undo(): Promise<void>;
  reloadSession(options?: {
    readonly studyEarly?: boolean;
    readonly overrideDeckId?: string;
  }): Promise<void>;
  refreshCaughtUpSession(): Promise<void>;
  openCardInfo(): Promise<void>;
  closeCardInfo(): void;
  openEditNote(): Promise<void>;
  closeEditNote(): void;
  updateEditNoteRevision(revision: number): void;
  saveEditNote(payload: NoteEditorSubmitPayload): Promise<NoteEditorSubmitResult>;
  showFeedback(input: {
    readonly idPrefix: string;
    readonly message: string;
    readonly tone: ActiveReviewToast["tone"];
    readonly canUndo?: boolean;
    readonly announce?: boolean;
  }): void;
  dismissToast(): void;
}

const ACTION_FEEDBACK: Readonly<
  Record<
    StudyCardActionInput["kind"],
    {
      readonly toastIdPrefix: string;
      readonly message: string;
      readonly fallbackError: string;
    }
  >
> = {
  bury_card: {
    toastIdPrefix: "act",
    message: "Buried Card until tomorrow.",
    fallbackError: "Could not apply Card action.",
  },
  bury_note: {
    toastIdPrefix: "act",
    message: "Buried Note's Cards until tomorrow.",
    fallbackError: "Could not apply Card action.",
  },
  suspend_card: {
    toastIdPrefix: "act",
    message: "Suspended Card.",
    fallbackError: "Could not apply Card action.",
  },
  suspend_note: {
    toastIdPrefix: "act",
    message: "Suspended all Cards for this Note.",
    fallbackError: "Could not apply Card action.",
  },
  trash_note: {
    toastIdPrefix: "act",
    message: "Moved Note to Trash.",
    fallbackError: "Could not apply Card action.",
  },
  set_due_date: {
    toastIdPrefix: "due",
    message: "Updated Card due date.",
    fallbackError: "Could not set Card due date.",
  },
  reset_card: {
    toastIdPrefix: "reset",
    message: "Reset Card to New.",
    fallbackError: "Could not reset Card.",
  },
};

const LEADING_UNDO_PATTERN = /^undo(?:\s+|$)/i;
const RATING_LABEL_PATTERN = /^rating\s*\(([^)]+)\)$/i;

/**
 * Formats an undo entry label (such as `"Undo rating (Hard)"`) as a clear
 * confirmation message (such as `"Hard rating undone."`).
 */
function formatUndoneMessage(label: string): string {
  const withoutUndo = label.trim().replace(LEADING_UNDO_PATTERN, "").replace(/\.+$/, "").trim();
  if (!withoutUndo) {
    return "Action undone.";
  }
  const ratingMatch = RATING_LABEL_PATTERN.exec(withoutUndo);
  if (ratingMatch?.[1]) {
    return `${ratingMatch[1].trim()} rating undone.`;
  }
  return `${withoutUndo} undone.`;
}

function getTargetKey(session: StudySessionData | null): string | null {
  if (!session) {
    return null;
  }
  return `${session.scope}:${session.filteredDeckId ?? session.deckId}`;
}

type StaleSessionReason =
  | { readonly kind: "card_not_due" }
  | { readonly kind: "rate"; readonly cardId: string }
  | { readonly kind: "action" }
  | { readonly kind: "undo" };

function isSameActiveCard(previous: StudySessionData | null, next: StudySessionData): boolean {
  const previousCard = previous?.card;
  return Boolean(
    previousCard &&
      next.status === "active" &&
      next.card?.cardId === previousCard.cardId &&
      next.card?.seed === previousCard.seed,
  );
}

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

async function fetchNoteDetailStatus(
  transport: StudySessionTransport,
  noteId: string,
): Promise<
  | { readonly status: "ok"; readonly noteDetail: NoteDetailData }
  | { readonly status: "not_found" }
  | { readonly status: "error" }
> {
  try {
    return { status: "ok", noteDetail: await transport.getNoteDetail(noteId) };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return { status: "not_found" };
    }
    return { status: "error" };
  }
}

function maxRevision(a: number | undefined, b: number | undefined): number | undefined {
  return a !== undefined && b !== undefined ? Math.max(a, b) : (a ?? b);
}

function targetFromSession(session: StudySessionData): StudySessionTarget {
  return {
    scope: session.scope,
    deckId: session.deckId,
    filteredDeckId: session.filteredDeckId ?? null,
  };
}

export function createStudySessionController(options: {
  readonly initialSession: StudySessionData | null;
  readonly initialOverviewRevision?: number;
  readonly transport: StudySessionTransport;
  readonly createOperationId?: () => string | undefined;
  readonly now?: () => number;
  readonly onOverviewUpdated?: (overview: CollectionOverviewData) => void;
  readonly onOverviewRefreshNeeded?: () => void;
}): StudySessionController {
  const { transport } = options;
  const createOperationId = options.createOperationId ?? defaultCreateOperationId;
  const now = options.now ?? Date.now;

  let session: StudySessionData | null = options.initialSession;
  let reveal: RevealStudyCardData | null = null;
  let undoStack: readonly StudyUndoEntry[] = [];
  let busy = false;
  let toast: ActiveReviewToast | null = null;
  let announcement: StudyAnnouncement | null = null;
  let announcementSeq = 0;
  let cardInfo: StudySessionSnapshot["cardInfo"] = {
    open: false,
    data: null,
    loading: false,
    error: null,
  };
  let editNote: StudySessionSnapshot["editNote"] = {
    open: false,
    detail: null,
    loading: false,
    error: null,
  };
  let observedRevision = maxRevision(
    options.initialSession?.collectionRevision,
    options.initialOverviewRevision,
  );
  let currentTargetKey = getTargetKey(options.initialSession);
  let lastSubmittedAnswer: string | undefined;
  let sessionEpoch = 0;
  let disposed = false;
  let cardInfoAbort: AbortController | null = null;
  let cardInfoSeq = 0;
  let editNoteAbort: AbortController | null = null;
  let editNoteSeq = 0;

  const listeners = new Set<() => void>();

  const buildSnapshot = (): StudySessionSnapshot => ({
    session,
    reveal,
    undoStack,
    busy,
    toast,
    announcement,
    cardInfo,
    editNote,
    observedRevision,
  });

  let snapshot: StudySessionSnapshot = buildSnapshot();

  const emit = () => {
    snapshot = buildSnapshot();
    for (const listener of [...listeners]) {
      listener();
    }
  };

  const setAnnouncement = (message: string) => {
    announcementSeq += 1;
    announcement = { id: announcementSeq, message };
  };

  const setInfoToastAndAnnounce = (
    idPrefix: string,
    message: string,
    toastOptions?: { readonly canUndo?: boolean },
  ) => {
    setAnnouncement(message);
    toast = {
      id: `${idPrefix}-${now()}`,
      message,
      tone: "info",
      ...(toastOptions?.canUndo !== undefined ? { canUndo: toastOptions.canUndo } : {}),
    };
  };

  const setErrorToast = (error: unknown, fallbackMessage: string) => {
    toast = {
      id: `err-${now()}`,
      message: error instanceof Error ? error.message : fallbackMessage,
      tone: "error",
    };
  };

  const clearReveal = () => {
    reveal = null;
    lastSubmittedAnswer = undefined;
  };

  const pushUndoEntry = (entry: StudyUndoEntry) => {
    undoStack = [...undoStack, entry].slice(-STUDY_UNDO_STACK_LIMIT);
  };

  const abortCardInfoRequest = () => {
    if (cardInfoAbort) {
      cardInfoAbort.abort();
      cardInfoAbort = null;
    }
    cardInfoSeq += 1;
  };

  const abortEditNoteRequest = () => {
    if (editNoteAbort) {
      editNoteAbort.abort();
      editNoteAbort = null;
    }
    editNoteSeq += 1;
  };

  const abortStaleReadsForSessionTransition = (
    previousSession: StudySessionData | null,
    nextSession: StudySessionData | null,
  ) => {
    const cardChanged =
      previousSession?.card?.cardId !== nextSession?.card?.cardId ||
      previousSession?.card?.seed !== nextSession?.card?.seed ||
      getTargetKey(previousSession) !== getTargetKey(nextSession);
    if (!cardChanged) {
      return;
    }
    abortCardInfoRequest();
    abortEditNoteRequest();
    if (cardInfo.loading) {
      cardInfo = { ...cardInfo, loading: false };
    }
    if (editNote.loading) {
      editNote = { ...editNote, loading: false };
    }
  };

  const refreshRevealedCard = async (
    nextSession: StudySessionData,
    existingAttemptId: string | null,
    epoch: number,
  ): Promise<void> => {
    if (!nextSession.card) {
      clearReveal();
      return;
    }
    try {
      const refreshed = await transport.revealCard({
        target: targetFromSession(nextSession),
        cardId: nextSession.card.cardId,
        seed: nextSession.card.seed,
        submittedAnswer: lastSubmittedAnswer,
        refreshOnly: true,
        existingAttemptId,
      });
      if (disposed || epoch !== sessionEpoch) {
        return;
      }
      reveal = refreshed;
      const revealRevision = refreshed.collectionRevision;
      if (revealRevision !== undefined) {
        observedRevision = maxRevision(observedRevision, revealRevision);
        if (session) {
          session = {
            ...session,
            collectionRevision: maxRevision(session.collectionRevision, revealRevision),
          };
        }
      }
      return;
    } catch {
      if (disposed || epoch !== sessionEpoch) {
        return;
      }
      // Fall through to clearing the reveal so stale previews cannot be rated.
    }
    clearReveal();
  };

  const recoverStaleSession = async (
    current: StudySessionData,
    reason: StaleSessionReason,
    epoch: number,
  ): Promise<void> => {
    const admittedCardId = admittedCardIdForStaleRecovery(current, reason);
    const nextSession = await transport.loadSession({
      target: targetFromSession(current),
      studyEarly: current.studyEarly,
      ...(admittedCardId ? { admittedCardId } : {}),
    });
    if (disposed || epoch !== sessionEpoch) {
      return;
    }

    const previousCard = current.card;
    const sameCard = isSameActiveCard(current, nextSession);
    const wasRevealed = Boolean(previousCard && reveal && reveal.cardId === previousCard.cardId);
    const existingAttemptId = reveal?.attemptId ?? null;

    abortStaleReadsForSessionTransition(current, nextSession);
    session = nextSession;
    observedRevision = maxRevision(observedRevision, nextSession.collectionRevision);

    const refreshOrClearReveal = async () => {
      if (sameCard && wasRevealed) {
        await refreshRevealedCard(nextSession, existingAttemptId, epoch);
      } else {
        clearReveal();
      }
    };

    switch (reason.kind) {
      case "card_not_due":
        clearReveal();
        setInfoToastAndAnnounce("stale", CARD_NOT_DUE_MESSAGE, { canUndo: false });
        return;
      case "rate":
        if (nextSession.status !== "active" || nextSession.card?.cardId !== reason.cardId) {
          clearReveal();
          setInfoToastAndAnnounce("stale", CARD_NOT_DUE_MESSAGE, { canUndo: false });
          return;
        }
        await refreshOrClearReveal();
        if (disposed || epoch !== sessionEpoch) {
          return;
        }
        setInfoToastAndAnnounce(
          "stale",
          sameCard ? STALE_COLLECTION_MESSAGE : STALE_SESSION_REFRESHED_MESSAGE,
          { canUndo: false },
        );
        return;
      case "action":
        await refreshOrClearReveal();
        if (disposed || epoch !== sessionEpoch) {
          return;
        }
        setInfoToastAndAnnounce(
          "stale",
          sameCard ? STALE_COLLECTION_MESSAGE : STALE_SESSION_REFRESHED_MESSAGE,
          { canUndo: false },
        );
        return;
      case "undo":
        await refreshOrClearReveal();
        if (disposed || epoch !== sessionEpoch) {
          return;
        }
        setInfoToastAndAnnounce("stale", STALE_COLLECTION_MESSAGE, { canUndo: false });
        return;
      default: {
        const exhaustive: never = reason;
        throw new Error(`Unhandled stale session reason: ${String(exhaustive)}`);
      }
    }
  };

  return {
    getSnapshot() {
      return snapshot;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    syncRouteSession(initialSession) {
      if (disposed) {
        return;
      }
      abortCardInfoRequest();
      abortEditNoteRequest();
      sessionEpoch += 1;
      busy = false;
      session = initialSession;
      clearReveal();
      toast = null;
      cardInfo = { open: false, data: null, loading: false, error: null };
      editNote = { open: false, detail: null, loading: false, error: null };
      observedRevision = maxRevision(observedRevision, initialSession?.collectionRevision);

      const nextKey = getTargetKey(initialSession);
      if (nextKey !== currentTargetKey) {
        currentTargetKey = nextKey;
        undoStack = [];
        announcement = null;
      }
      emit();
    },

    syncOverviewRevision(revision) {
      if (disposed) {
        return;
      }
      const nextObserved = maxRevision(observedRevision, revision);
      if (nextObserved === observedRevision) {
        return;
      }
      observedRevision = nextObserved;
      emit();
    },

    dispose() {
      disposed = true;
      sessionEpoch += 1;
      abortCardInfoRequest();
      abortEditNoteRequest();
    },

    async reveal(input) {
      if (disposed || busy || !session) {
        return;
      }
      const currentSession = session;
      const epoch = sessionEpoch;
      lastSubmittedAnswer = input.submittedAnswer;
      busy = true;
      emit();

      try {
        const revealData = await transport.revealCard({
          target: targetFromSession(currentSession),
          cardId: input.cardId,
          seed: currentSession.card?.seed,
          submittedAnswer: input.submittedAnswer,
          operationId: createOperationId(),
        });
        if (disposed || epoch !== sessionEpoch) {
          return;
        }

        reveal = revealData;
        const revealRevision = revealData.collectionRevision;
        if (revealRevision !== undefined) {
          observedRevision = maxRevision(observedRevision, revealRevision);
          if (session) {
            session = {
              ...session,
              collectionRevision: maxRevision(session.collectionRevision, revealRevision),
            };
          }
        }

        if (revealData.gradingResult) {
          const grading = revealData.gradingResult;
          if (grading.passed) {
            setAnnouncement("Answer revealed. Type-in exact match.");
          } else {
            const submitted = grading.submitted.trim() || "(empty)";
            const expected = grading.expected.trim();
            setAnnouncement(
              `Answer revealed. Type-in mismatch: typed "${submitted}", expected "${expected}".`,
            );
          }
        } else {
          setAnnouncement("Answer revealed.");
        }
      } catch (error) {
        if (disposed || epoch !== sessionEpoch) {
          return;
        }
        setErrorToast(error, "Could not reveal Card answer.");
      } finally {
        if (!disposed && epoch === sessionEpoch) {
          busy = false;
          emit();
        }
      }
    },

    async rate(input) {
      if (disposed || busy || !session) {
        return;
      }
      const currentSession = session;
      const epoch = sessionEpoch;
      const currentReveal = reveal;
      busy = true;
      emit();

      try {
        const outcome = await transport.rateCard({
          target: targetFromSession(currentSession),
          cardId: input.cardId,
          rating: input.rating,
          durationMs: input.durationMs,
          attemptId: input.attemptId,
          studyEarly: currentSession.studyEarly,
          baseRevision: observedRevision,
          operationId: createOperationId(),
        });
        if (disposed || epoch !== sessionEpoch) {
          return;
        }

        switch (outcome.status) {
          case "card_not_eligible":
            await recoverStaleSession(currentSession, { kind: "card_not_due" }, epoch);
            return;
          case "stale_base_revision":
            await recoverStaleSession(
              currentSession,
              { kind: "rate", cardId: input.cardId },
              epoch,
            );
            return;
          case "ok":
            break;
          default: {
            const exhaustive: never = outcome;
            throw new Error(`Unhandled rate outcome: ${String(exhaustive)}`);
          }
        }

        const rateData = outcome.data;
        const intervalLabel =
          currentReveal?.cardId === input.cardId
            ? currentReveal.ratingPreviews[input.rating]?.label
            : undefined;
        pushUndoEntry(rateData.undoEntry);
        abortStaleReadsForSessionTransition(currentSession, rateData.nextSession);
        session = rateData.nextSession;
        observedRevision = maxRevision(observedRevision, rateData.nextSession.collectionRevision);
        clearReveal();

        const ratingMessage = intervalLabel
          ? `Rated ${RATING_LABELS[input.rating]}. Next interval: ${intervalLabel}.`
          : `Rated ${RATING_LABELS[input.rating]}.`;

        if (rateData.leechTriggered) {
          setAnnouncement(ratingMessage);
          toast = {
            id: `leech-${now()}`,
            message:
              rateData.leechActionApplied === "suspend"
                ? 'Card reached Leech threshold: tagged "leech" and auto-suspended.'
                : 'Card reached Leech threshold and tagged "leech".',
            tone: "warning",
            canUndo: true,
          };
        } else if (rateData.buriedSiblingIds.length > 0) {
          const count = rateData.buriedSiblingIds.length;
          const siblingMessage = `Buried ${count} sibling ${count === 1 ? "Card" : "Cards"} until tomorrow.`;
          setAnnouncement(`${ratingMessage} ${siblingMessage}`);
          toast = {
            id: `sib-${now()}`,
            message: siblingMessage,
            tone: "info",
            canUndo: false,
          };
        } else {
          setAnnouncement(ratingMessage);
          toast = null;
        }
      } catch (error) {
        if (disposed || epoch !== sessionEpoch) {
          return;
        }
        setErrorToast(error, "Could not record Review.");
      } finally {
        if (!disposed && epoch === sessionEpoch) {
          busy = false;
          emit();
        }
      }
    },

    async applyCardAction(input) {
      const currentSession = session;
      const activeCard = currentSession?.card;
      if (disposed || busy || !currentSession || !activeCard) {
        return;
      }
      const activeCardId = activeCard.cardId;
      const feedback = ACTION_FEEDBACK[input.kind];
      const epoch = sessionEpoch;
      busy = true;
      emit();

      try {
        const outcome = await transport.applyCardAction({
          target: targetFromSession(currentSession),
          cardId: activeCardId,
          action: input,
          studyEarly: currentSession.studyEarly,
          baseRevision: observedRevision,
          operationId: createOperationId(),
        });
        if (disposed || epoch !== sessionEpoch) {
          return;
        }

        switch (outcome.status) {
          case "card_not_eligible":
            await recoverStaleSession(currentSession, { kind: "card_not_due" }, epoch);
            return;
          case "stale_base_revision":
            await recoverStaleSession(currentSession, { kind: "action" }, epoch);
            return;
          case "ok":
            break;
          default: {
            const exhaustive: never = outcome;
            throw new Error(`Unhandled card action outcome: ${String(exhaustive)}`);
          }
        }

        pushUndoEntry(outcome.data.undoEntry);
        abortStaleReadsForSessionTransition(currentSession, outcome.data.nextSession);
        session = outcome.data.nextSession;
        observedRevision = maxRevision(
          observedRevision,
          outcome.data.nextSession.collectionRevision,
        );
        clearReveal();
        setInfoToastAndAnnounce(feedback.toastIdPrefix, feedback.message, { canUndo: true });
      } catch (error) {
        if (disposed || epoch !== sessionEpoch) {
          return;
        }
        setErrorToast(error, feedback.fallbackError);
      } finally {
        if (!disposed && epoch === sessionEpoch) {
          busy = false;
          emit();
        }
      }
    },

    async undo() {
      if (disposed || busy || !session || undoStack.length === 0) {
        return;
      }
      const topEntry = undoStack[undoStack.length - 1];
      if (!topEntry) {
        return;
      }
      const currentSession = session;
      const epoch = sessionEpoch;
      busy = true;
      emit();

      try {
        const outcome = await transport.undoAction({
          target: targetFromSession(currentSession),
          entry: topEntry,
          studyEarly: currentSession.studyEarly,
          baseRevision: observedRevision,
          operationId: createOperationId(),
        });
        if (disposed || epoch !== sessionEpoch) {
          return;
        }

        switch (outcome.status) {
          case "card_not_eligible":
            await recoverStaleSession(currentSession, { kind: "card_not_due" }, epoch);
            return;
          case "stale_base_revision":
            await recoverStaleSession(currentSession, { kind: "undo" }, epoch);
            return;
          case "ok":
            break;
          default: {
            const exhaustive: never = outcome;
            throw new Error(`Unhandled undo outcome: ${String(exhaustive)}`);
          }
        }

        undoStack = undoStack.slice(0, -1);
        abortStaleReadsForSessionTransition(currentSession, outcome.data.nextSession);
        session = outcome.data.nextSession;
        observedRevision = maxRevision(
          observedRevision,
          outcome.data.nextSession.collectionRevision,
        );
        clearReveal();
        setInfoToastAndAnnounce("undo", formatUndoneMessage(topEntry.label), { canUndo: false });
      } catch (error) {
        if (disposed || epoch !== sessionEpoch) {
          return;
        }
        setErrorToast(error, "Could not undo last action.");
      } finally {
        if (!disposed && epoch === sessionEpoch) {
          busy = false;
          emit();
        }
      }
    },

    async reloadSession(reloadOptions) {
      if (disposed || busy || !session) {
        return;
      }
      const currentSession = session;
      const epoch = sessionEpoch;
      const target: StudySessionTarget = reloadOptions?.overrideDeckId
        ? { scope: "deck", deckId: reloadOptions.overrideDeckId, filteredDeckId: null }
        : targetFromSession(currentSession);
      const studyEarly = reloadOptions?.studyEarly ?? currentSession.studyEarly;

      busy = true;
      emit();

      try {
        const nextSession = await transport.loadSession({ target, studyEarly });
        if (disposed || epoch !== sessionEpoch) {
          return;
        }
        abortStaleReadsForSessionTransition(currentSession, nextSession);
        session = nextSession;
        observedRevision = maxRevision(observedRevision, nextSession.collectionRevision);
        clearReveal();
        if (toast?.id.startsWith("stale-")) {
          toast = null;
        }
        const nextKey = getTargetKey(nextSession);
        if (nextKey !== currentTargetKey) {
          currentTargetKey = nextKey;
          undoStack = [];
          announcement = null;
        }
      } catch (error) {
        if (disposed || epoch !== sessionEpoch) {
          return;
        }
        setErrorToast(error, "Could not load study session.");
      } finally {
        if (!disposed && epoch === sessionEpoch) {
          busy = false;
          emit();
        }
      }
    },

    async refreshCaughtUpSession() {
      if (disposed || !session) {
        return;
      }
      const currentSession = session;
      const epoch = sessionEpoch;
      let nextSession: StudySessionData | null = null;
      try {
        nextSession = await transport.loadSession({
          target: targetFromSession(currentSession),
          studyEarly: currentSession.studyEarly,
        });
      } catch {
        return;
      }
      if (disposed || epoch !== sessionEpoch || !session) {
        return;
      }
      observedRevision = maxRevision(observedRevision, nextSession.collectionRevision);
      if (nextSession.status === "caught_up") {
        session = nextSession;
      } else {
        // Keep the caught-up view mounted so the stale-revision notice stays visible.
        session = {
          ...session,
          collectionRevision: maxRevision(
            session.collectionRevision,
            nextSession.collectionRevision,
          ),
        };
      }
      emit();
    },

    async openCardInfo() {
      if (disposed) {
        return;
      }
      const activeCardId = session?.card?.cardId;
      if (!activeCardId) {
        return;
      }
      abortCardInfoRequest();
      const seq = cardInfoSeq;
      const epoch = sessionEpoch;
      const abortController = new AbortController();
      cardInfoAbort = abortController;

      cardInfo = {
        open: true,
        data: cardInfo.data?.cardId === activeCardId ? cardInfo.data : null,
        loading: true,
        error: null,
      };
      emit();

      try {
        const data = await transport.getCardInfo(activeCardId, { signal: abortController.signal });
        if (
          disposed ||
          abortController.signal.aborted ||
          epoch !== sessionEpoch ||
          seq !== cardInfoSeq ||
          !cardInfo.open ||
          session?.card?.cardId !== activeCardId
        ) {
          return;
        }
        cardInfoAbort = null;
        cardInfo = { open: true, data, loading: false, error: null };
        emit();
      } catch (error) {
        if (
          disposed ||
          abortController.signal.aborted ||
          epoch !== sessionEpoch ||
          seq !== cardInfoSeq ||
          !cardInfo.open ||
          session?.card?.cardId !== activeCardId
        ) {
          return;
        }
        cardInfoAbort = null;
        cardInfo = {
          open: true,
          data: cardInfo.data,
          loading: false,
          error: error instanceof Error ? error.message : "Could not load Card Info.",
        };
        emit();
      }
    },

    closeCardInfo() {
      if (disposed) {
        return;
      }
      abortCardInfoRequest();
      if (!cardInfo.open && !cardInfo.loading) {
        return;
      }
      cardInfo = { ...cardInfo, open: false, loading: false };
      emit();
    },

    async openEditNote() {
      if (disposed) {
        return;
      }
      const activeNoteId = session?.card?.noteId;
      if (!activeNoteId) {
        return;
      }
      abortEditNoteRequest();
      const seq = editNoteSeq;
      const epoch = sessionEpoch;
      const abortController = new AbortController();
      editNoteAbort = abortController;

      editNote = {
        open: true,
        detail: null,
        loading: true,
        error: null,
      };
      emit();

      try {
        const detail = await transport.getNoteDetail(activeNoteId, {
          signal: abortController.signal,
        });
        if (
          disposed ||
          abortController.signal.aborted ||
          epoch !== sessionEpoch ||
          seq !== editNoteSeq ||
          !editNote.open ||
          session?.card?.noteId !== activeNoteId
        ) {
          return;
        }
        editNoteAbort = null;
        observedRevision = maxRevision(observedRevision, detail.revision);
        editNote = { open: true, detail, loading: false, error: null };
        emit();
      } catch (error) {
        if (
          disposed ||
          abortController.signal.aborted ||
          epoch !== sessionEpoch ||
          seq !== editNoteSeq ||
          !editNote.open ||
          session?.card?.noteId !== activeNoteId
        ) {
          return;
        }
        editNoteAbort = null;
        editNote = {
          open: true,
          detail: null,
          loading: false,
          error: error instanceof Error ? error.message : "Could not load Note for editing.",
        };
        emit();
      }
    },

    closeEditNote() {
      if (disposed) {
        return;
      }
      abortEditNoteRequest();
      if (
        !editNote.open &&
        !editNote.loading &&
        editNote.detail === null &&
        editNote.error === null
      ) {
        return;
      }
      editNote = { open: false, detail: null, loading: false, error: null };
      emit();
    },

    updateEditNoteRevision(revision) {
      if (disposed) {
        return;
      }
      const nextObserved = maxRevision(observedRevision, revision);
      const nextDetailRevision = editNote.detail
        ? Math.max(editNote.detail.revision, revision)
        : undefined;
      if (
        nextObserved === observedRevision &&
        (!editNote.detail || nextDetailRevision === editNote.detail.revision)
      ) {
        return;
      }
      observedRevision = nextObserved;
      if (editNote.detail && nextDetailRevision !== undefined) {
        editNote = {
          ...editNote,
          detail: {
            ...editNote.detail,
            revision: nextDetailRevision,
          },
        };
      }
      emit();
    },

    async saveEditNote(payload) {
      const detail = editNote.detail;
      if (!detail) {
        throw new Error("No active Note to save.");
      }

      const epoch = sessionEpoch;
      const targetSession = session;
      const activeCardId = targetSession?.card?.cardId ?? null;
      const wasRevealed = Boolean(activeCardId && reveal && reveal.cardId === activeCardId);
      const existingAttemptId = wasRevealed ? (reveal?.attemptId ?? null) : null;
      const defaultDeckId =
        targetSession?.card?.noteId === detail.note.id
          ? targetSession.card.homeDeckId
          : (detail.cards.find((c) => c.trashedAt === null)?.deckId ?? payload.deckId);

      const commitSessionAndSyncReveal = async (
        nextSession: StudySessionData,
        sameCard: boolean,
      ): Promise<void> => {
        abortStaleReadsForSessionTransition(targetSession, nextSession);
        session = nextSession;
        observedRevision = maxRevision(observedRevision, nextSession.collectionRevision);
        if (sameCard && wasRevealed && nextSession.card) {
          await refreshRevealedCard(nextSession, existingAttemptId, epoch);
        } else if (!sameCard) {
          clearReveal();
        }
      };

      let patchResult: PatchCollectionNoteResult;
      try {
        patchResult = await transport.patchNote({
          noteId: detail.note.id,
          fields: payload.fields,
          tags: payload.tags,
          defaultDeckId,
          confirmOrphanCards: payload.confirmOrphanCards,
          baseRevision: detail.revision,
        });
      } catch (error) {
        if (!isStaleBaseRevisionError(error)) {
          throw error;
        }
        if (disposed || epoch !== sessionEpoch) {
          throw new Error(STALE_COLLECTION_MESSAGE);
        }

        const [detailResult, , nextSession] = await Promise.all([
          fetchNoteDetailStatus(transport, detail.note.id),
          Promise.resolve(options.onOverviewRefreshNeeded?.()).catch(() => null),
          targetSession
            ? transport
                .loadSession({
                  target: targetFromSession(targetSession),
                  studyEarly: targetSession.studyEarly,
                  ...(activeCardId ? { admittedCardId: activeCardId } : {}),
                })
                .catch(() => null)
            : Promise.resolve(null),
        ]);

        if (!disposed && epoch === sessionEpoch && nextSession) {
          await commitSessionAndSyncReveal(
            nextSession,
            isSameActiveCard(targetSession, nextSession),
          );
        }

        if (!disposed && epoch === sessionEpoch && detailResult.status === "ok") {
          observedRevision = maxRevision(observedRevision, detailResult.noteDetail.revision);
        }

        if (
          detailResult.status === "not_found" ||
          (detailResult.status === "ok" && detailResult.noteDetail.note.trashedAt !== null)
        ) {
          if (!disposed && epoch === sessionEpoch) {
            emit();
          }
          throw new Error(STALE_NOTE_MISSING_MESSAGE);
        }
        if (detailResult.status === "error") {
          if (!disposed && epoch === sessionEpoch) {
            emit();
          }
          throw new Error(STALE_COLLECTION_MESSAGE);
        }
        if (hasNoteContentChanged(detail, detailResult.noteDetail)) {
          if (!disposed && epoch === sessionEpoch) {
            emit();
          }
          throw new Error(STALE_NOTE_CHANGED_MESSAGE);
        }

        if (!disposed && epoch === sessionEpoch) {
          editNote = {
            ...editNote,
            detail: detailResult.noteDetail,
          };
          emit();
        }
        throw new Error(STALE_COLLECTION_MESSAGE);
      }

      if (patchResult.status === "orphan_confirmation_required") {
        return patchResult;
      }

      const activeCardCount =
        patchResult.noteDetail?.cards.filter((c) => c.trashedAt === null).length ?? 0;

      if (disposed || epoch !== sessionEpoch) {
        return {
          status: "saved",
          noteId: detail.note.id,
          cardCount: activeCardCount,
        };
      }

      observedRevision = maxRevision(
        observedRevision,
        maxRevision(patchResult.overview?.collection.revision, patchResult.noteDetail?.revision),
      );

      if (patchResult.overview) {
        options.onOverviewUpdated?.(patchResult.overview);
      } else {
        options.onOverviewRefreshNeeded?.();
      }

      let stayedOnSameCard = false;
      let nextSessionStatus: StudySessionData["status"] | null = null;
      if (targetSession) {
        let nextSession: StudySessionData;
        try {
          nextSession = await transport.loadSession({
            target: targetFromSession(targetSession),
            studyEarly: targetSession.studyEarly,
            ...(activeCardId ? { preferredCardId: activeCardId } : {}),
          });
        } catch (error) {
          throw new Error(
            error instanceof Error
              ? error.message
              : "Saved Note, but could not refresh study session.",
          );
        }
        if (disposed || epoch !== sessionEpoch) {
          return {
            status: "saved",
            noteId: detail.note.id,
            cardCount: activeCardCount,
          };
        }
        nextSessionStatus = nextSession.status;
        stayedOnSameCard = Boolean(
          activeCardId &&
            nextSession.status === "active" &&
            nextSession.card?.cardId === activeCardId,
        );
        await commitSessionAndSyncReveal(nextSession, stayedOnSameCard);
        if (disposed || epoch !== sessionEpoch) {
          return {
            status: "saved",
            noteId: detail.note.id,
            cardCount: activeCardCount,
          };
        }
      }

      abortEditNoteRequest();
      editNote = { open: false, detail: null, loading: false, error: null };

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
      setInfoToastAndAnnounce("edit", message, { canUndo: false });
      emit();

      return {
        status: "saved",
        noteId: detail.note.id,
        cardCount: activeCardCount,
      };
    },

    showFeedback(input) {
      if (disposed) {
        return;
      }
      if (input.announce) {
        setAnnouncement(input.message);
      }
      toast = {
        id: `${input.idPrefix}-${now()}`,
        message: input.message,
        tone: input.tone,
        ...(input.canUndo !== undefined ? { canUndo: input.canUndo } : {}),
      };
      emit();
    },

    dismissToast() {
      if (disposed || toast === null) {
        return;
      }
      toast = null;
      emit();
    },
  };
}

export function useStudySessionController(options: {
  readonly initialSession: StudySessionData | null;
  readonly overviewRevision?: number;
  readonly transport?: StudySessionTransport;
  readonly onOverviewUpdated?: (overview: CollectionOverviewData) => void;
  readonly onOverviewRefreshNeeded?: () => void;
}): { readonly state: StudySessionSnapshot; readonly controller: StudySessionController } {
  const latestOptionsRef = useRef(options);
  latestOptionsRef.current = options;

  const [controller, setController] = useState<StudySessionController>(() =>
    createStudySessionController({
      initialSession: options.initialSession,
      initialOverviewRevision: options.overviewRevision,
      transport: options.transport ?? httpStudySessionTransport,
      onOverviewUpdated: (overview) => latestOptionsRef.current.onOverviewUpdated?.(overview),
      onOverviewRefreshNeeded: () => latestOptionsRef.current.onOverviewRefreshNeeded?.(),
    }),
  );
  const disposedControllerRef = useRef<StudySessionController | null>(null);
  const lastInitialSessionRef = useRef(options.initialSession);

  useEffect(() => {
    if (disposedControllerRef.current === controller) {
      const latest = latestOptionsRef.current;
      lastInitialSessionRef.current = latest.initialSession;
      setController(
        createStudySessionController({
          initialSession: latest.initialSession,
          initialOverviewRevision: latest.overviewRevision,
          transport: latest.transport ?? httpStudySessionTransport,
          onOverviewUpdated: (overview) => latestOptionsRef.current.onOverviewUpdated?.(overview),
          onOverviewRefreshNeeded: () => latestOptionsRef.current.onOverviewRefreshNeeded?.(),
        }),
      );
      return;
    }
    return () => {
      disposedControllerRef.current = controller;
      controller.dispose();
    };
  }, [controller]);

  useEffect(() => {
    if (lastInitialSessionRef.current !== options.initialSession) {
      lastInitialSessionRef.current = options.initialSession;
      controller.syncRouteSession(options.initialSession);
    }
  }, [controller, options.initialSession]);

  useEffect(() => {
    controller.syncOverviewRevision(options.overviewRevision);
  }, [controller, options.overviewRevision]);

  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );

  return { state, controller };
}
