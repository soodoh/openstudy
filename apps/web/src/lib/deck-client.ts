import type { DeckOverrides, StudyDay } from "@openstudy/domain";
import type { CollectionOverviewData } from "../server/runtime-registry";
import { ApiError } from "./http-error";
import { createOperationId } from "./operation-id";

export interface DeckMutationOverviewResult {
  readonly overview?: CollectionOverviewData;
}

interface DeckMutationResponseBody {
  readonly overview?: CollectionOverviewData;
  readonly code?: string;
  readonly error?: string;
}

async function sendDeckMutation<TBody extends DeckMutationResponseBody>(
  path: string,
  method: "POST" | "PATCH" | "DELETE",
  payload: Record<string, unknown>,
  fallbackError: string,
): Promise<TBody | null> {
  const response = await fetch(path, {
    method,
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({
      ...payload,
      operationId: createOperationId(),
    }),
  });
  const body = (await response.json().catch(() => null)) as TBody | null;
  if (!response.ok) {
    throw new ApiError(body?.error ?? fallbackError, {
      status: response.status,
      code: body?.code,
    });
  }
  return body;
}

export async function createDeckApi(input: {
  readonly name: string;
  readonly parentDeckId: string | null;
  readonly baseRevision?: number | null;
  readonly fallbackError?: string;
}): Promise<DeckMutationOverviewResult> {
  const payload: Record<string, unknown> = {
    name: input.name,
    parentDeckId: input.parentDeckId,
  };
  if (input.baseRevision !== undefined) {
    payload.baseRevision = input.baseRevision;
  }
  const body = await sendDeckMutation<DeckMutationResponseBody>(
    "/api/collection/decks",
    "POST",
    payload,
    input.fallbackError ?? "Could not create Deck.",
  );
  return { overview: body?.overview };
}

export async function patchDeckApi(input: {
  readonly deckId: string;
  readonly name?: string;
  readonly parentDeckId?: string | null;
  readonly presetId?: string;
  readonly overrides?: DeckOverrides;
  readonly baseRevision?: number | null;
  readonly fallbackError?: string;
}): Promise<DeckMutationOverviewResult> {
  const payload: Record<string, unknown> = {};
  if (input.name !== undefined) payload.name = input.name;
  if (input.parentDeckId !== undefined) payload.parentDeckId = input.parentDeckId;
  if (input.presetId !== undefined) payload.presetId = input.presetId;
  if (input.overrides !== undefined) payload.overrides = input.overrides;
  if (input.baseRevision !== undefined) payload.baseRevision = input.baseRevision;

  const body = await sendDeckMutation<DeckMutationResponseBody>(
    `/api/collection/decks/${encodeURIComponent(input.deckId)}`,
    "PATCH",
    payload,
    input.fallbackError ?? "Could not update Deck.",
  );
  return { overview: body?.overview };
}

export async function setDeckTodayLimitsApi(input: {
  readonly deckId: string;
  readonly limits: {
    readonly studyDay: StudyDay;
    readonly newPerDay?: number | null;
    readonly reviewsPerDay?: number | null;
  } | null;
  readonly baseRevision?: number | null;
  readonly fallbackError?: string;
}): Promise<DeckMutationOverviewResult> {
  const todayDailyLimits =
    input.limits === null
      ? null
      : {
          ...(input.limits.newPerDay != null ? { newPerDay: input.limits.newPerDay } : {}),
          ...(input.limits.reviewsPerDay != null
            ? { reviewsPerDay: input.limits.reviewsPerDay }
            : {}),
          studyDay: input.limits.studyDay,
        };
  return patchDeckApi({
    deckId: input.deckId,
    overrides: { todayDailyLimits },
    baseRevision: input.baseRevision,
    fallbackError:
      input.fallbackError ??
      (input.limits === null
        ? "Could not reset today's daily limits."
        : "Could not save today's daily limits."),
  });
}

export async function unburyDeckApi(input: {
  readonly deckId: string;
  readonly baseRevision?: number | null;
  readonly fallbackError?: string;
}): Promise<DeckMutationOverviewResult & { readonly unburiedCardIds: readonly string[] }> {
  const payload: Record<string, unknown> = {};
  if (input.baseRevision !== undefined) {
    payload.baseRevision = input.baseRevision;
  }
  const body = await sendDeckMutation<
    DeckMutationResponseBody & { readonly unburiedCardIds?: readonly string[] }
  >(
    `/api/collection/decks/${encodeURIComponent(input.deckId)}/unbury`,
    "POST",
    payload,
    input.fallbackError ?? "Could not unbury Cards.",
  );
  return {
    unburiedCardIds: body?.unburiedCardIds ?? [],
    overview: body?.overview,
  };
}

export async function applyPresetToSubdecksApi(input: {
  readonly deckId: string;
  readonly presetId: string;
  readonly baseRevision?: number | null;
  readonly fallbackError?: string;
}): Promise<DeckMutationOverviewResult & { readonly updatedDeckIds?: readonly string[] }> {
  const payload: Record<string, unknown> = {
    presetId: input.presetId,
  };
  if (input.baseRevision !== undefined) {
    payload.baseRevision = input.baseRevision;
  }
  const body = await sendDeckMutation<
    DeckMutationResponseBody & { readonly updatedDeckIds?: readonly string[] }
  >(
    `/api/collection/decks/${encodeURIComponent(input.deckId)}/apply-preset`,
    "POST",
    payload,
    input.fallbackError ?? "Could not apply preset to subdecks.",
  );
  return {
    updatedDeckIds: body?.updatedDeckIds,
    overview: body?.overview,
  };
}

export async function trashDeckApi(input: {
  readonly deckId: string;
  readonly baseRevision?: number | null;
  readonly fallbackError?: string;
}): Promise<DeckMutationOverviewResult> {
  const payload: Record<string, unknown> = {};
  if (input.baseRevision !== undefined) {
    payload.baseRevision = input.baseRevision;
  }
  const body = await sendDeckMutation<DeckMutationResponseBody>(
    `/api/collection/decks/${encodeURIComponent(input.deckId)}`,
    "DELETE",
    payload,
    input.fallbackError ?? "Could not move Deck to Trash.",
  );
  return { overview: body?.overview };
}
