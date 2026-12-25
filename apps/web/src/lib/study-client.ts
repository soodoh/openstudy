import type { ReviewRating } from "@openstudy/domain";
import type {
  ActiveReviewCardAction,
  ResetCardsDialogSubmitPayload,
  SetDueDateDialogSubmitPayload,
} from "@openstudy/ui";
import type {
  NoteDetailData,
  RateStudyCardData,
  RevealStudyCardData,
  StudyCardActionData,
  StudyCardInfoData,
  StudySessionData,
  StudySessionScope,
  StudyUndoEntry,
  UndoStudyActionData,
} from "../server/runtime-registry";
import { ApiError, isStaleRevisionResponse } from "./http-error";
import {
  getCollectionNoteDetailApi,
  type PatchCollectionNoteResult,
  patchCollectionNoteApi,
} from "./note-editor-client";

export interface StudySessionTarget {
  readonly scope: StudySessionScope;
  readonly deckId: string;
  readonly filteredDeckId?: string | null;
}

export type StudyCardActionInput =
  | { readonly kind: ActiveReviewCardAction }
  | { readonly kind: "set_due_date"; readonly payload: SetDueDateDialogSubmitPayload }
  | { readonly kind: "reset_card"; readonly payload: ResetCardsDialogSubmitPayload };

export type StudyMutationOutcome<T> =
  | { readonly status: "ok"; readonly data: T }
  | { readonly status: "card_not_eligible" }
  | { readonly status: "stale_base_revision" };

export interface StudySessionTransport {
  loadSession(input: {
    readonly target: StudySessionTarget;
    readonly studyEarly: boolean;
    readonly preferredCardId?: string;
    readonly admittedCardId?: string;
    readonly signal?: AbortSignal;
  }): Promise<StudySessionData>;
  revealCard(input: {
    readonly target: StudySessionTarget;
    readonly cardId: string;
    readonly seed?: string;
    readonly submittedAnswer?: string;
    readonly refreshOnly?: boolean;
    readonly existingAttemptId?: string | null;
    readonly operationId?: string;
  }): Promise<RevealStudyCardData>;
  rateCard(input: {
    readonly target: StudySessionTarget;
    readonly cardId: string;
    readonly rating: ReviewRating;
    readonly durationMs: number;
    readonly attemptId: string | null;
    readonly studyEarly: boolean;
    readonly baseRevision?: number;
    readonly operationId?: string;
  }): Promise<StudyMutationOutcome<RateStudyCardData>>;
  applyCardAction(input: {
    readonly target: StudySessionTarget;
    readonly cardId: string;
    readonly action: StudyCardActionInput;
    readonly studyEarly: boolean;
    readonly baseRevision?: number;
    readonly operationId?: string;
  }): Promise<StudyMutationOutcome<StudyCardActionData>>;
  undoAction(input: {
    readonly target: StudySessionTarget;
    readonly entry: StudyUndoEntry;
    readonly studyEarly: boolean;
    readonly baseRevision?: number;
    readonly operationId?: string;
  }): Promise<StudyMutationOutcome<UndoStudyActionData>>;
  getCardInfo(
    cardId: string,
    options?: { readonly signal?: AbortSignal },
  ): Promise<StudyCardInfoData>;
  getNoteDetail(
    noteId: string,
    options?: { readonly signal?: AbortSignal },
  ): Promise<NoteDetailData>;
  patchNote(input: {
    readonly noteId: string;
    readonly fields: Readonly<Record<string, string>>;
    readonly tags: readonly string[];
    readonly defaultDeckId?: string;
    readonly confirmOrphanCards: boolean;
    readonly baseRevision?: number | null;
  }): Promise<PatchCollectionNoteResult>;
}

export async function getStudyCardInfoApi(
  cardId: string,
  options?: { readonly signal?: AbortSignal },
): Promise<StudyCardInfoData> {
  const response = await fetch(`/api/study/cards/${encodeURIComponent(cardId)}/info`, {
    credentials: "same-origin",
    ...(options?.signal ? { signal: options.signal } : {}),
  });
  const body = (await response.json().catch(() => null)) as {
    cardInfo?: StudyCardInfoData;
    code?: string;
    error?: string;
  } | null;
  if (!response.ok || !body?.cardInfo) {
    throw new ApiError(body?.error ?? "Could not load Card Info.", {
      status: response.status,
      code: body?.code,
    });
  }
  return body.cardInfo;
}

function targetPayload(target: StudySessionTarget): Record<string, string> {
  if (target.scope === "filtered_deck" && target.filteredDeckId) {
    return { filteredDeckId: target.filteredDeckId };
  }
  return { deckId: target.deckId };
}

function serializeCardAction(action: StudyCardActionInput): {
  readonly payload: Record<string, unknown>;
  readonly fallbackError: string;
} {
  switch (action.kind) {
    case "set_due_date":
      return {
        payload: { action: "set_due_date", setDueDate: action.payload },
        fallbackError: "Could not set Card due date.",
      };
    case "reset_card":
      return {
        payload: { action: "reset_card", resetCard: action.payload },
        fallbackError: "Could not reset Card.",
      };
    case "bury_card":
    case "bury_note":
    case "suspend_card":
    case "suspend_note":
    case "trash_note":
      return {
        payload: { action: action.kind },
        fallbackError: "Could not apply Card action.",
      };
    default: {
      const exhaustive: never = action;
      throw new Error(`Unhandled StudyCardActionInput: ${String(exhaustive)}`);
    }
  }
}

async function sendStudyMutation<TData, TKey extends string>(
  path: string,
  payload: Record<string, unknown>,
  resultKey: TKey,
  fallbackError: string,
): Promise<StudyMutationOutcome<TData>> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(payload),
  });
  const body = (await response.json().catch(() => null)) as
    | ({ readonly code?: string; readonly error?: string } & Partial<Record<TKey, TData>>)
    | null;

  if (response.status === 409 && body?.code === "CARD_NOT_ELIGIBLE") {
    return { status: "card_not_eligible" };
  }
  if (isStaleRevisionResponse(response, body)) {
    return { status: "stale_base_revision" };
  }
  const data = body?.[resultKey];
  if (!response.ok || data === undefined) {
    throw new ApiError(body?.error ?? fallbackError, {
      status: response.status,
      code: body?.code,
    });
  }
  return { status: "ok", data };
}

export const httpStudySessionTransport: StudySessionTransport = {
  async loadSession(input) {
    const params = new URLSearchParams();
    if (input.target.scope === "filtered_deck" && input.target.filteredDeckId) {
      params.set("filteredDeckId", input.target.filteredDeckId);
    } else {
      params.set("deckId", input.target.deckId);
    }
    if (input.studyEarly) {
      params.set("studyEarly", "1");
    }
    if (input.admittedCardId) {
      params.set("admittedCardId", input.admittedCardId);
    }
    if (input.preferredCardId) {
      params.set("cardId", input.preferredCardId);
    }
    const response = await fetch(`/api/study/session?${params.toString()}`, {
      credentials: "same-origin",
      ...(input.signal ? { signal: input.signal } : {}),
    });
    const body = (await response.json().catch(() => null)) as {
      session?: StudySessionData;
      code?: string;
      error?: string;
    } | null;
    if (!response.ok || !body?.session) {
      throw new ApiError(body?.error ?? "Could not load study session.", {
        status: response.status,
        code: body?.code,
      });
    }
    return body.session;
  },

  async revealCard(input) {
    const response = await fetch("/api/study/reveal", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({
        ...targetPayload(input.target),
        cardId: input.cardId,
        ...(input.seed !== undefined ? { seed: input.seed } : {}),
        ...(input.submittedAnswer !== undefined ? { submittedAnswer: input.submittedAnswer } : {}),
        ...(input.refreshOnly ? { refreshOnly: true } : {}),
        ...(input.existingAttemptId !== undefined
          ? { existingAttemptId: input.existingAttemptId }
          : {}),
        ...(input.operationId !== undefined ? { operationId: input.operationId } : {}),
      }),
    });
    const body = (await response.json().catch(() => null)) as {
      reveal?: RevealStudyCardData;
      code?: string;
      error?: string;
    } | null;
    if (!response.ok || !body?.reveal) {
      throw new ApiError(body?.error ?? "Could not reveal Card answer.", {
        status: response.status,
        code: body?.code,
      });
    }
    return body.reveal;
  },

  rateCard(input) {
    return sendStudyMutation<RateStudyCardData, "rate">(
      "/api/study/rate",
      {
        ...targetPayload(input.target),
        cardId: input.cardId,
        rating: input.rating,
        durationMs: input.durationMs,
        attemptId: input.attemptId,
        studyEarly: input.studyEarly,
        ...(input.baseRevision !== undefined ? { baseRevision: input.baseRevision } : {}),
        ...(input.operationId !== undefined ? { operationId: input.operationId } : {}),
      },
      "rate",
      "Could not record Review.",
    );
  },

  applyCardAction(input) {
    const serialized = serializeCardAction(input.action);
    return sendStudyMutation<StudyCardActionData, "result">(
      "/api/study/action",
      {
        ...targetPayload(input.target),
        cardId: input.cardId,
        ...serialized.payload,
        studyEarly: input.studyEarly,
        ...(input.baseRevision !== undefined ? { baseRevision: input.baseRevision } : {}),
        ...(input.operationId !== undefined ? { operationId: input.operationId } : {}),
      },
      "result",
      serialized.fallbackError,
    );
  },

  undoAction(input) {
    return sendStudyMutation<UndoStudyActionData, "undo">(
      "/api/study/undo",
      {
        ...targetPayload(input.target),
        entry: input.entry,
        studyEarly: input.studyEarly,
        ...(input.baseRevision !== undefined ? { baseRevision: input.baseRevision } : {}),
        ...(input.operationId !== undefined ? { operationId: input.operationId } : {}),
      },
      "undo",
      "Could not undo last action.",
    );
  },

  getCardInfo(cardId, options) {
    return getStudyCardInfoApi(cardId, options);
  },

  getNoteDetail(noteId, options) {
    return getCollectionNoteDetailApi(noteId, {
      ...options,
      fallbackError: "Could not load Note for editing.",
    });
  },

  patchNote(input) {
    return patchCollectionNoteApi(input);
  },
};
