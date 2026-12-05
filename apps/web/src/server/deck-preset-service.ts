import { randomUUID } from "node:crypto";
import {
  executeCollectionCommand,
  type OpenStudyDatabase,
  previewDeckPresetReschedule,
} from "@openstudy/db";
import { DOMAIN_COMMAND_SCHEMA_VERSION, validateDeckPresetConfig } from "@openstudy/domain";
import { resolveMutationCollectionId, resolveUserCollectionId } from "./collection-access";
import { mapCommandFailure } from "./route-helpers";
import type {
  ApplyPresetToSubdecksRequest,
  CollectionMutationResult,
  CollectionQueryResult,
  CreateDeckPresetRequest,
  DeckPresetReschedulePreviewData,
  DeleteDeckPresetRequest,
  PreviewDeckPresetRescheduleRequest,
  RescheduleDeckPresetCardsRequest,
  UpdateDeckPresetRequest,
  UpdateDeckSettingsRequest,
} from "./runtime-registry";

export function createCollectionDeckPreset(
  database: OpenStudyDatabase,
  userId: string,
  input: CreateDeckPresetRequest,
): CollectionMutationResult<{ readonly presetId: string }> {
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }

  const presetId = input.id?.trim() || randomUUID();
  const operationId = input.operationId?.trim() || randomUUID();

  const res = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId,
      collectionId: resolved.collectionId,
      baseRevision: input.baseRevision ?? null,
      command: {
        type: "deck_preset.create",
        payload: {
          id: presetId,
          name: input.name,
          config: input.config,
        },
      },
    },
    { actorUserId: userId },
  );

  if (!res.ok) {
    return mapCommandFailure(res);
  }

  return {
    ok: true,
    status: res.receipt.replayed ? 200 : 201,
    data: { presetId: res.receipt.entityIds[0] ?? presetId },
    receipt: res.receipt,
  };
}

export function updateCollectionDeckPreset(
  database: OpenStudyDatabase,
  userId: string,
  input: UpdateDeckPresetRequest,
): CollectionMutationResult<{ readonly presetId: string }> {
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
        type: "deck_preset.update",
        payload: {
          id: input.presetId,
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.config !== undefined ? { config: input.config } : {}),
        },
      },
    },
    { actorUserId: userId },
  );

  if (!res.ok) {
    return mapCommandFailure(res);
  }

  return {
    ok: true,
    status: 200,
    data: { presetId: input.presetId },
    receipt: res.receipt,
  };
}

export function deleteCollectionDeckPreset(
  database: OpenStudyDatabase,
  userId: string,
  input: DeleteDeckPresetRequest,
): CollectionMutationResult<{ readonly presetId: string }> {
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
        type: "deck_preset.delete",
        payload: { id: input.presetId },
      },
    },
    { actorUserId: userId },
  );

  if (!res.ok) {
    return mapCommandFailure(res);
  }

  return {
    ok: true,
    status: 200,
    data: { presetId: input.presetId },
    receipt: res.receipt,
  };
}

export function previewCollectionDeckPresetReschedule(
  database: OpenStudyDatabase,
  userId: string,
  input: PreviewDeckPresetRescheduleRequest,
): CollectionQueryResult<DeckPresetReschedulePreviewData> {
  const resolved = resolveUserCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }

  if (input.mode !== "memory_state" && input.mode !== "replay_history") {
    return {
      ok: false,
      status: 400,
      error: 'mode must be "memory_state" or "replay_history".',
    };
  }

  if (input.configOverride !== undefined) {
    const check = validateDeckPresetConfig(input.configOverride);
    if (!check.ok) {
      const firstIssue = check.issues[0];
      return {
        ok: false,
        status: 400,
        error: firstIssue
          ? `Invalid configOverride at ${firstIssue.path}: ${firstIssue.message}`
          : "Invalid configOverride.",
      };
    }
  }

  const preview = previewDeckPresetReschedule(database, resolved.collectionId, {
    presetId: input.presetId,
    mode: input.mode,
    configOverride: input.configOverride,
    now: input.now,
  });

  if (!preview) {
    return {
      ok: false,
      status: 404,
      error: `Deck Preset "${input.presetId}" not found.`,
    };
  }

  return { ok: true, data: preview };
}

export function rescheduleCollectionDeckPresetCards(
  database: OpenStudyDatabase,
  userId: string,
  input: RescheduleDeckPresetCardsRequest,
): CollectionMutationResult<{ readonly affectedCardIds: readonly string[] }> {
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
        type: "deck_preset.reschedule_cards",
        payload: {
          presetId: input.presetId,
          mode: input.mode,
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
    data: { affectedCardIds: res.receipt.entityIds },
    receipt: res.receipt,
  };
}

export function updateCollectionDeckSettings(
  database: OpenStudyDatabase,
  userId: string,
  input: UpdateDeckSettingsRequest,
): CollectionMutationResult<{ readonly deckId: string }> {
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
        type: "deck.update",
        payload: {
          id: input.deckId,
          ...(input.presetId !== undefined ? { presetId: input.presetId } : {}),
          ...(input.overrides !== undefined ? { overrides: input.overrides } : {}),
        },
      },
    },
    { actorUserId: userId },
  );

  if (!res.ok) {
    return mapCommandFailure(res);
  }

  return {
    ok: true,
    status: 200,
    data: { deckId: input.deckId },
    receipt: res.receipt,
  };
}

export function applyPresetToCollectionSubdecks(
  database: OpenStudyDatabase,
  userId: string,
  input: ApplyPresetToSubdecksRequest,
): CollectionMutationResult<{ readonly updatedDeckIds: readonly string[] }> {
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
        type: "deck.apply_preset_to_subdecks",
        payload: {
          id: input.deckId,
          presetId: input.presetId,
        },
      },
    },
    { actorUserId: userId },
  );

  if (!res.ok) {
    return mapCommandFailure(res);
  }

  return {
    ok: true,
    status: 200,
    data: { updatedDeckIds: res.receipt.entityIds },
    receipt: res.receipt,
  };
}
