import { randomUUID } from "node:crypto";
import { previewDeckPresetReschedule } from "@openstudy/db";
import { validateDeckPresetConfig } from "@openstudy/domain";
import type { CollectionContext } from "./collection-context";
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
  ctx: CollectionContext,
  input: CreateDeckPresetRequest,
): CollectionMutationResult<{ readonly presetId: string }> {
  const presetId = input.id?.trim() || randomUUID();

  const res = ctx.run(
    {
      type: "deck_preset.create",
      payload: {
        id: presetId,
        name: input.name,
        config: input.config,
      },
    },
    { operationId: input.operationId, baseRevision: input.baseRevision },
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
  ctx: CollectionContext,
  input: UpdateDeckPresetRequest,
): CollectionMutationResult<{ readonly presetId: string }> {
  const res = ctx.run(
    {
      type: "deck_preset.update",
      payload: {
        id: input.presetId,
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.config !== undefined ? { config: input.config } : {}),
      },
    },
    { operationId: input.operationId, baseRevision: input.baseRevision },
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
  ctx: CollectionContext,
  input: DeleteDeckPresetRequest,
): CollectionMutationResult<{ readonly presetId: string }> {
  const res = ctx.run(
    {
      type: "deck_preset.delete",
      payload: { id: input.presetId },
    },
    { operationId: input.operationId, baseRevision: input.baseRevision },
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
  ctx: CollectionContext,
  input: PreviewDeckPresetRescheduleRequest,
): CollectionQueryResult<DeckPresetReschedulePreviewData> {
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

  const preview = previewDeckPresetReschedule(ctx.database, ctx.collectionId, {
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
  ctx: CollectionContext,
  input: RescheduleDeckPresetCardsRequest,
): CollectionMutationResult<{ readonly affectedCardIds: readonly string[] }> {
  const res = ctx.run(
    {
      type: "deck_preset.reschedule_cards",
      payload: {
        presetId: input.presetId,
        mode: input.mode,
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
    data: { affectedCardIds: res.receipt.entityIds },
    receipt: res.receipt,
  };
}

export function updateCollectionDeckSettings(
  ctx: CollectionContext,
  input: UpdateDeckSettingsRequest,
): CollectionMutationResult<{ readonly deckId: string }> {
  const res = ctx.run(
    {
      type: "deck.update",
      payload: {
        id: input.deckId,
        ...(input.presetId !== undefined ? { presetId: input.presetId } : {}),
        ...(input.overrides !== undefined ? { overrides: input.overrides } : {}),
      },
    },
    { operationId: input.operationId, baseRevision: input.baseRevision },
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
  ctx: CollectionContext,
  input: ApplyPresetToSubdecksRequest,
): CollectionMutationResult<{ readonly updatedDeckIds: readonly string[] }> {
  const res = ctx.run(
    {
      type: "deck.apply_preset_to_subdecks",
      payload: {
        id: input.deckId,
        presetId: input.presetId,
      },
    },
    { operationId: input.operationId, baseRevision: input.baseRevision },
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
