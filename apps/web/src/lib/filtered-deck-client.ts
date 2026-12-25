import type { FilteredDeckCramDelays, FilteredDeckFilter } from "@openstudy/domain";
import type { FilteredDeckBuilderPreview } from "@openstudy/ui";
import type { CollectionOverviewData } from "../server/runtime-registry";
import { ApiError } from "./http-error";
import { createOperationId } from "./operation-id";

export async function previewFilteredDeckApi(
  filters: readonly FilteredDeckFilter[],
  excludeFilteredDeckId?: string | null,
): Promise<FilteredDeckBuilderPreview> {
  const response = await fetch("/api/collection/filtered-decks/preview", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({
      filters,
      excludeFilteredDeckId: excludeFilteredDeckId ?? null,
    }),
  });
  const body = (await response.json().catch(() => null)) as {
    preview?: FilteredDeckBuilderPreview;
    error?: string;
  } | null;
  if (!response.ok || !body?.preview) {
    throw new Error(body?.error ?? "Could not preview Filtered Deck.");
  }
  return body.preview;
}

interface FilteredDeckMutationResponseBody {
  readonly filteredDeckId?: string;
  readonly pulledCount?: number;
  readonly returnedCount?: number;
  readonly overview?: CollectionOverviewData;
  readonly code?: string;
  readonly error?: string;
}

async function sendFilteredDeckMutation(
  path: string,
  method: "POST" | "PATCH" | "DELETE",
  payload: Record<string, unknown>,
  fallbackError: string,
): Promise<FilteredDeckMutationResponseBody | null> {
  const response = await fetch(path, {
    method,
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({
      ...payload,
      operationId: createOperationId(),
    }),
  });
  const body = (await response.json().catch(() => null)) as FilteredDeckMutationResponseBody | null;
  if (!response.ok) {
    throw new ApiError(body?.error ?? fallbackError, {
      status: response.status,
      code: body?.code,
    });
  }
  return body;
}

export async function createFilteredDeckApi(input: {
  readonly name: string;
  readonly filters: readonly FilteredDeckFilter[];
  readonly reschedule: boolean;
  readonly cramDelays: FilteredDeckCramDelays;
  readonly buildNow?: boolean;
  readonly baseRevision?: number | null;
}): Promise<{
  readonly filteredDeckId: string;
  readonly pulledCount: number;
  readonly overview?: CollectionOverviewData;
}> {
  const body = await sendFilteredDeckMutation(
    "/api/collection/filtered-decks",
    "POST",
    {
      name: input.name,
      filters: input.filters,
      reschedule: input.reschedule,
      cramDelays: input.cramDelays,
      buildNow: input.buildNow ?? true,
      baseRevision: input.baseRevision ?? null,
    },
    "Could not create Filtered Deck.",
  );
  if (!body?.filteredDeckId) {
    throw new ApiError(body?.error ?? "Could not create Filtered Deck.", {
      status: 500,
      code: body?.code,
    });
  }
  return {
    filteredDeckId: body.filteredDeckId,
    pulledCount: body.pulledCount ?? 0,
    overview: body.overview,
  };
}

export async function updateFilteredDeckApi(input: {
  readonly filteredDeckId: string;
  readonly name?: string;
  readonly filters?: readonly FilteredDeckFilter[];
  readonly reschedule?: boolean;
  readonly cramDelays?: FilteredDeckCramDelays;
  readonly rebuildNow?: boolean;
  readonly baseRevision?: number | null;
}): Promise<{
  readonly filteredDeckId: string;
  readonly pulledCount: number;
  readonly overview?: CollectionOverviewData;
}> {
  const body = await sendFilteredDeckMutation(
    `/api/collection/filtered-decks/${encodeURIComponent(input.filteredDeckId)}`,
    "PATCH",
    {
      name: input.name,
      filters: input.filters,
      reschedule: input.reschedule,
      cramDelays: input.cramDelays,
      rebuildNow: input.rebuildNow ?? true,
      baseRevision: input.baseRevision ?? null,
    },
    "Could not update Filtered Deck.",
  );
  if (!body?.filteredDeckId) {
    throw new ApiError(body?.error ?? "Could not update Filtered Deck.", {
      status: 500,
      code: body?.code,
    });
  }
  return {
    filteredDeckId: body.filteredDeckId,
    pulledCount: body.pulledCount ?? 0,
    overview: body.overview,
  };
}

export async function rebuildFilteredDeckApi(
  filteredDeckId: string,
  baseRevision?: number | null,
): Promise<{
  readonly pulledCount: number;
  readonly overview?: CollectionOverviewData;
}> {
  const body = await sendFilteredDeckMutation(
    `/api/collection/filtered-decks/${encodeURIComponent(filteredDeckId)}/rebuild`,
    "POST",
    { baseRevision: baseRevision ?? null },
    "Could not rebuild Filtered Deck.",
  );
  return {
    pulledCount: body?.pulledCount ?? 0,
    overview: body?.overview,
  };
}

export async function emptyFilteredDeckApi(
  filteredDeckId: string,
  baseRevision?: number | null,
): Promise<{
  readonly returnedCount: number;
  readonly overview?: CollectionOverviewData;
}> {
  const body = await sendFilteredDeckMutation(
    `/api/collection/filtered-decks/${encodeURIComponent(filteredDeckId)}/empty`,
    "POST",
    { baseRevision: baseRevision ?? null },
    "Could not empty Filtered Deck.",
  );
  return {
    returnedCount: body?.returnedCount ?? 0,
    overview: body?.overview,
  };
}

export async function deleteFilteredDeckApi(
  filteredDeckId: string,
  baseRevision?: number | null,
): Promise<{
  readonly returnedCount: number;
  readonly overview?: CollectionOverviewData;
}> {
  const body = await sendFilteredDeckMutation(
    `/api/collection/filtered-decks/${encodeURIComponent(filteredDeckId)}`,
    "DELETE",
    { baseRevision: baseRevision ?? null },
    "Could not delete Filtered Deck.",
  );
  return {
    returnedCount: body?.returnedCount ?? 0,
    overview: body?.overview,
  };
}
