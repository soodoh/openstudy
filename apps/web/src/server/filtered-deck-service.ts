import { randomUUID } from "node:crypto";
import { previewFilteredDeckMatch } from "@openstudy/db";
import type { CollectionContext } from "./collection-context";
import { mapCommandFailure } from "./route-helpers";
import type {
  CollectionMutationResult,
  CollectionQueryResult,
  CreateFilteredDeckRequest,
  DeleteFilteredDeckRequest,
  EmptyFilteredDeckRequest,
  FilteredDeckMatchPreviewData,
  PreviewFilteredDeckRequest,
  RebuildFilteredDeckRequest,
  UpdateFilteredDeckRequest,
} from "./runtime-registry";

export function previewCollectionFilteredDeck(
  ctx: CollectionContext,
  input: PreviewFilteredDeckRequest,
): CollectionQueryResult<FilteredDeckMatchPreviewData> {
  const preview = previewFilteredDeckMatch(ctx.database, ctx.collectionId, {
    filters: input.filters,
    excludeFilteredDeckId: input.excludeFilteredDeckId ?? null,
    now: input.now ?? Date.now(),
  });
  return { ok: true, data: preview };
}

export function createCollectionFilteredDeck(
  ctx: CollectionContext,
  input: CreateFilteredDeckRequest,
): CollectionMutationResult<{ readonly filteredDeckId: string; readonly pulledCount: number }> {
  const id = input.id?.trim() || randomUUID();
  const res = ctx.run(
    {
      type: "filtered_deck.create",
      payload: {
        id,
        name: input.name,
        filters: input.filters,
        reschedule: input.reschedule,
        ...(input.cramDelays !== undefined ? { cramDelays: input.cramDelays } : {}),
        buildNow: input.buildNow ?? true,
      },
    },
    { operationId: input.operationId, baseRevision: input.baseRevision, now: input.now },
  );

  if (!res.ok) {
    return mapCommandFailure(res);
  }

  return {
    ok: true,
    status: res.receipt.replayed ? 200 : 201,
    data: {
      filteredDeckId: res.receipt.entityIds[0] ?? id,
      pulledCount: Math.max(0, res.receipt.entityIds.length - 1),
    },
    receipt: res.receipt,
  };
}

export function updateCollectionFilteredDeck(
  ctx: CollectionContext,
  input: UpdateFilteredDeckRequest,
): CollectionMutationResult<{ readonly filteredDeckId: string; readonly pulledCount: number }> {
  const res = ctx.run(
    {
      type: "filtered_deck.update",
      payload: {
        id: input.filteredDeckId,
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.filters !== undefined ? { filters: input.filters } : {}),
        ...(input.reschedule !== undefined ? { reschedule: input.reschedule } : {}),
        ...(input.cramDelays !== undefined ? { cramDelays: input.cramDelays } : {}),
        ...(input.rebuildNow !== undefined ? { rebuildNow: input.rebuildNow } : {}),
      },
    },
    { operationId: input.operationId, baseRevision: input.baseRevision, now: input.now },
  );

  if (!res.ok) {
    return mapCommandFailure(res);
  }

  return {
    ok: true,
    status: 200,
    data: {
      filteredDeckId: input.filteredDeckId,
      pulledCount: Math.max(0, res.receipt.entityIds.length - 1),
    },
    receipt: res.receipt,
  };
}

export function rebuildCollectionFilteredDeck(
  ctx: CollectionContext,
  input: RebuildFilteredDeckRequest,
): CollectionMutationResult<{ readonly filteredDeckId: string; readonly pulledCount: number }> {
  const res = ctx.run(
    {
      type: "filtered_deck.build",
      payload: { id: input.filteredDeckId },
    },
    { operationId: input.operationId, baseRevision: input.baseRevision, now: input.now },
  );

  if (!res.ok) {
    return mapCommandFailure(res);
  }

  return {
    ok: true,
    status: 200,
    data: {
      filteredDeckId: input.filteredDeckId,
      pulledCount: Math.max(0, res.receipt.entityIds.length - 1),
    },
    receipt: res.receipt,
  };
}

export function emptyCollectionFilteredDeck(
  ctx: CollectionContext,
  input: EmptyFilteredDeckRequest,
): CollectionMutationResult<{ readonly filteredDeckId: string; readonly returnedCount: number }> {
  const res = ctx.run(
    {
      type: "filtered_deck.empty",
      payload: { id: input.filteredDeckId },
    },
    { operationId: input.operationId, baseRevision: input.baseRevision, now: input.now },
  );

  if (!res.ok) {
    return mapCommandFailure(res);
  }

  return {
    ok: true,
    status: 200,
    data: {
      filteredDeckId: input.filteredDeckId,
      returnedCount: Math.max(0, res.receipt.entityIds.length - 1),
    },
    receipt: res.receipt,
  };
}

export function deleteCollectionFilteredDeck(
  ctx: CollectionContext,
  input: DeleteFilteredDeckRequest,
): CollectionMutationResult<{ readonly filteredDeckId: string; readonly returnedCount: number }> {
  const res = ctx.run(
    {
      type: "filtered_deck.delete",
      payload: { id: input.filteredDeckId },
    },
    { operationId: input.operationId, baseRevision: input.baseRevision, now: input.now },
  );

  if (!res.ok) {
    return mapCommandFailure(res);
  }

  return {
    ok: true,
    status: 200,
    data: {
      filteredDeckId: input.filteredDeckId,
      returnedCount: Math.max(0, res.receipt.entityIds.length - 1),
    },
    receipt: res.receipt,
  };
}
