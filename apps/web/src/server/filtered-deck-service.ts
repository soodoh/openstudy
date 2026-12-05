import { randomUUID } from "node:crypto";
import {
  executeCollectionCommand,
  type OpenStudyDatabase,
  previewFilteredDeckMatch,
} from "@openstudy/db";
import { DOMAIN_COMMAND_SCHEMA_VERSION } from "@openstudy/domain";
import { resolveMutationCollectionId, resolveUserCollectionId } from "./collection-access";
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
  database: OpenStudyDatabase,
  userId: string,
  input: PreviewFilteredDeckRequest,
): CollectionQueryResult<FilteredDeckMatchPreviewData> {
  const resolved = resolveUserCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }
  const preview = previewFilteredDeckMatch(database, resolved.collectionId, {
    filters: input.filters,
    excludeFilteredDeckId: input.excludeFilteredDeckId ?? null,
    now: input.now ?? Date.now(),
  });
  return { ok: true, data: preview };
}

export function createCollectionFilteredDeck(
  database: OpenStudyDatabase,
  userId: string,
  input: CreateFilteredDeckRequest,
): CollectionMutationResult<{ readonly filteredDeckId: string; readonly pulledCount: number }> {
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }

  const id = input.id?.trim() || randomUUID();
  const operationId = input.operationId?.trim() || randomUUID();
  const res = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId,
      collectionId: resolved.collectionId,
      baseRevision: input.baseRevision ?? null,
      command: {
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
    },
    { actorUserId: userId, now: input.now },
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
  database: OpenStudyDatabase,
  userId: string,
  input: UpdateFilteredDeckRequest,
): CollectionMutationResult<{ readonly filteredDeckId: string; readonly pulledCount: number }> {
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }

  const operationId = input.operationId?.trim() || randomUUID();
  const res = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId,
      collectionId: resolved.collectionId,
      baseRevision: input.baseRevision ?? null,
      command: {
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
    },
    { actorUserId: userId, now: input.now },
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
  database: OpenStudyDatabase,
  userId: string,
  input: RebuildFilteredDeckRequest,
): CollectionMutationResult<{ readonly filteredDeckId: string; readonly pulledCount: number }> {
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }

  const operationId = input.operationId?.trim() || randomUUID();
  const res = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId,
      collectionId: resolved.collectionId,
      baseRevision: input.baseRevision ?? null,
      command: {
        type: "filtered_deck.build",
        payload: { id: input.filteredDeckId },
      },
    },
    { actorUserId: userId, now: input.now },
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
  database: OpenStudyDatabase,
  userId: string,
  input: EmptyFilteredDeckRequest,
): CollectionMutationResult<{ readonly filteredDeckId: string; readonly returnedCount: number }> {
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }

  const operationId = input.operationId?.trim() || randomUUID();
  const res = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId,
      collectionId: resolved.collectionId,
      baseRevision: input.baseRevision ?? null,
      command: {
        type: "filtered_deck.empty",
        payload: { id: input.filteredDeckId },
      },
    },
    { actorUserId: userId, now: input.now },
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
  database: OpenStudyDatabase,
  userId: string,
  input: DeleteFilteredDeckRequest,
): CollectionMutationResult<{ readonly filteredDeckId: string; readonly returnedCount: number }> {
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }

  const operationId = input.operationId?.trim() || randomUUID();
  const res = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId,
      collectionId: resolved.collectionId,
      baseRevision: input.baseRevision ?? null,
      command: {
        type: "filtered_deck.delete",
        payload: { id: input.filteredDeckId },
      },
    },
    { actorUserId: userId, now: input.now },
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
