import type { FilteredDeckCramDelays, FilteredDeckFilter, StudyDay } from "@openstudy/domain";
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
  const response = await fetch("/api/collection/filtered-decks", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({
      name: input.name,
      filters: input.filters,
      reschedule: input.reschedule,
      cramDelays: input.cramDelays,
      buildNow: input.buildNow ?? true,
      baseRevision: input.baseRevision ?? null,
      operationId: createOperationId(),
    }),
  });
  const body = (await response.json().catch(() => null)) as {
    filteredDeckId?: string;
    pulledCount?: number;
    overview?: CollectionOverviewData;
    error?: string;
  } | null;
  if (!response.ok || !body?.filteredDeckId) {
    throw new Error(body?.error ?? "Could not create Filtered Deck.");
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
  const response = await fetch(
    `/api/collection/filtered-decks/${encodeURIComponent(input.filteredDeckId)}`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({
        name: input.name,
        filters: input.filters,
        reschedule: input.reschedule,
        cramDelays: input.cramDelays,
        rebuildNow: input.rebuildNow ?? true,
        baseRevision: input.baseRevision ?? null,
        operationId: createOperationId(),
      }),
    },
  );
  const body = (await response.json().catch(() => null)) as {
    filteredDeckId?: string;
    pulledCount?: number;
    overview?: CollectionOverviewData;
    error?: string;
  } | null;
  if (!response.ok || !body?.filteredDeckId) {
    throw new Error(body?.error ?? "Could not update Filtered Deck.");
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
  const response = await fetch(
    `/api/collection/filtered-decks/${encodeURIComponent(filteredDeckId)}/rebuild`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({
        baseRevision: baseRevision ?? null,
        operationId: createOperationId(),
      }),
    },
  );
  const body = (await response.json().catch(() => null)) as {
    pulledCount?: number;
    overview?: CollectionOverviewData;
    code?: string;
    error?: string;
  } | null;
  if (!response.ok) {
    throw new ApiError(body?.error ?? "Could not rebuild Filtered Deck.", {
      status: response.status,
      code: body?.code,
    });
  }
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
  const response = await fetch(
    `/api/collection/filtered-decks/${encodeURIComponent(filteredDeckId)}/empty`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({
        baseRevision: baseRevision ?? null,
        operationId: createOperationId(),
      }),
    },
  );
  const body = (await response.json().catch(() => null)) as {
    returnedCount?: number;
    overview?: CollectionOverviewData;
    code?: string;
    error?: string;
  } | null;
  if (!response.ok) {
    throw new ApiError(body?.error ?? "Could not empty Filtered Deck.", {
      status: response.status,
      code: body?.code,
    });
  }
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
  const response = await fetch(
    `/api/collection/filtered-decks/${encodeURIComponent(filteredDeckId)}`,
    {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({
        baseRevision: baseRevision ?? null,
        operationId: createOperationId(),
      }),
    },
  );
  const body = (await response.json().catch(() => null)) as {
    returnedCount?: number;
    overview?: CollectionOverviewData;
    error?: string;
  } | null;
  if (!response.ok) {
    throw new Error(body?.error ?? "Could not delete Filtered Deck.");
  }
  return {
    returnedCount: body?.returnedCount ?? 0,
    overview: body?.overview,
  };
}

export async function increaseDeckTodayLimitsApi(input: {
  readonly deckId: string;
  readonly studyDay: StudyDay;
  readonly newPerDay: number;
  readonly reviewsPerDay: number;
  readonly baseRevision?: number | null;
}): Promise<{ readonly overview?: CollectionOverviewData }> {
  const response = await fetch(`/api/collection/decks/${encodeURIComponent(input.deckId)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({
      overrides: {
        todayDailyLimits: {
          newPerDay: input.newPerDay,
          reviewsPerDay: input.reviewsPerDay,
          studyDay: input.studyDay,
        },
      },
      baseRevision: input.baseRevision ?? null,
      operationId: createOperationId(),
    }),
  });
  const body = (await response.json().catch(() => null)) as {
    overview?: CollectionOverviewData;
    error?: string;
  } | null;
  if (!response.ok) {
    throw new Error(body?.error ?? "Could not increase today's daily limits.");
  }
  return { overview: body?.overview };
}
