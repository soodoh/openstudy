import { randomUUID } from "node:crypto";
import {
  extractMediaAssetIdsFromNote,
  extractMediaAssetIdsFromNoteType,
} from "@openstudy/card-runtime";
import { getNoteTypesOverview } from "@openstudy/db";
import type { CollectionContext } from "./collection-context";
import { type MediaSigningCredentials, signOwnedMediaAssets } from "./media-service";
import { mapCommandFailure } from "./route-helpers";
import type {
  CollectionMutationResult,
  CollectionQueryResult,
  CreateNoteTypeRequest,
  DeleteNoteTypeRequest,
  NoteTypesOverviewData,
  UpdateNoteTypeRequest,
} from "./runtime-registry";

/** Signs the Media Asset capabilities it returns with `signing` (the admitted browser session). */
export function getUserNoteTypesOverview(
  ctx: CollectionContext,
  signing: MediaSigningCredentials,
  now?: number,
): CollectionQueryResult<NoteTypesOverviewData> {
  const overview = getNoteTypesOverview(ctx.database, ctx.collectionId);
  if (!overview) {
    return { ok: false, status: 404, error: "Collection not found." };
  }

  const assetIdsToSign = new Set<string>();
  for (const asset of overview.staticMediaAssets) {
    assetIdsToSign.add(asset.id);
  }
  for (const nt of overview.noteTypes) {
    for (const id of extractMediaAssetIdsFromNoteType(nt)) {
      assetIdsToSign.add(id);
    }
    const usage = overview.usageByNoteTypeId[nt.id];
    if (usage) {
      for (const sample of usage.sampleNotes) {
        for (const id of extractMediaAssetIdsFromNote(nt, sample.fields)) {
          assetIdsToSign.add(id);
        }
      }
    }
  }

  const ids = [...assetIdsToSign];
  const signed = signOwnedMediaAssets(ctx, signing, ids, now);

  return {
    ok: true,
    data: {
      ...overview,
      mediaUrls: signed.urls,
      mediaUrlsExpiresAt: signed.expiresAt,
      mediaMimeTypes: signed.mimeTypes,
      allowedMediaOrigin: signing.origin,
    },
  };
}

export function createCollectionNoteType(
  ctx: CollectionContext,
  input: CreateNoteTypeRequest,
): CollectionMutationResult<{ readonly noteTypeId: string }> {
  const noteTypeId = input.id?.trim() || randomUUID();

  const res = ctx.run(
    {
      type: "note_type.create",
      payload: {
        id: noteTypeId,
        name: input.name,
        kind: input.kind,
        builtInKind: null,
        css: input.css,
        fields: input.fields,
        cardTemplates: input.cardTemplates,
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
    data: { noteTypeId: res.receipt.entityIds[0] ?? noteTypeId },
    receipt: res.receipt,
  };
}

export function updateCollectionNoteType(
  ctx: CollectionContext,
  input: UpdateNoteTypeRequest,
): CollectionMutationResult<{ readonly noteTypeId: string }> {
  const res = ctx.run(
    {
      type: "note_type.update",
      payload: {
        id: input.noteTypeId,
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.css !== undefined ? { css: input.css } : {}),
        ...(input.fields !== undefined ? { fields: input.fields } : {}),
        ...(input.cardTemplates !== undefined ? { cardTemplates: input.cardTemplates } : {}),
        ...(input.confirmOrphanCards !== undefined
          ? { confirmOrphanCards: input.confirmOrphanCards }
          : {}),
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
    data: { noteTypeId: input.noteTypeId },
    receipt: res.receipt,
  };
}

export function deleteCollectionNoteType(
  ctx: CollectionContext,
  input: DeleteNoteTypeRequest,
): CollectionMutationResult<{ readonly noteTypeId: string }> {
  const res = ctx.run(
    { type: "note_type.delete", payload: { id: input.noteTypeId } },
    { operationId: input.operationId, baseRevision: input.baseRevision },
  );
  if (!res.ok) {
    return mapCommandFailure(res);
  }
  return { ok: true, status: 200, data: { noteTypeId: input.noteTypeId }, receipt: res.receipt };
}
