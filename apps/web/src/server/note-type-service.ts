import { randomUUID } from "node:crypto";
import {
  extractMediaAssetIdsFromNote,
  extractMediaAssetIdsFromNoteType,
} from "@openstudy/card-runtime";
import {
  executeCollectionCommand,
  getNoteTypesOverview,
  type OpenStudyDatabase,
} from "@openstudy/db";
import { DOMAIN_COMMAND_SCHEMA_VERSION } from "@openstudy/domain";
import { resolveMutationCollectionId, resolveUserCollectionId } from "./collection-access";
import type { InstanceConfig } from "./config";
import { signOwnedMediaAssets } from "./media-service";
import { mapCommandFailure } from "./route-helpers";
import type {
  CollectionMutationResult,
  CollectionQueryResult,
  CreateNoteTypeRequest,
  DeleteNoteTypeRequest,
  MediaViewer,
  NoteTypesOverviewData,
  UpdateNoteTypeRequest,
} from "./runtime-registry";

export function getUserNoteTypesOverview(
  database: OpenStudyDatabase,
  config: InstanceConfig,
  viewer: MediaViewer,
  now?: number,
): CollectionQueryResult<NoteTypesOverviewData> {
  const resolved = resolveUserCollectionId(database, viewer.userId);
  if (!resolved.ok) {
    return resolved;
  }

  const overview = getNoteTypesOverview(database, resolved.collectionId);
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
  const signed = signOwnedMediaAssets(
    database,
    {
      origin: config.origin,
      signingKey: config.secrets.getAppSigningKey(),
      sessionId: viewer.sessionId,
    },
    viewer.userId,
    resolved.collectionId,
    ids,
    now,
  );

  return {
    ok: true,
    data: {
      ...overview,
      mediaUrls: signed.urls,
      mediaUrlsExpiresAt: signed.expiresAt,
      mediaMimeTypes: signed.mimeTypes,
      allowedMediaOrigin: config.origin,
    },
  };
}

export function createCollectionNoteType(
  database: OpenStudyDatabase,
  userId: string,
  input: CreateNoteTypeRequest,
): CollectionMutationResult<{ readonly noteTypeId: string }> {
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }

  const noteTypeId = input.id?.trim() || randomUUID();
  const operationId = input.operationId?.trim() || randomUUID();

  const res = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId,
      collectionId: resolved.collectionId,
      baseRevision: input.baseRevision ?? null,
      command: {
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
    },
    { actorUserId: userId },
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
  database: OpenStudyDatabase,
  userId: string,
  input: UpdateNoteTypeRequest,
): CollectionMutationResult<{ readonly noteTypeId: string }> {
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
    },
    { actorUserId: userId },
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
  database: OpenStudyDatabase,
  userId: string,
  input: DeleteNoteTypeRequest,
): CollectionMutationResult<{ readonly noteTypeId: string }> {
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }
  const res = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: input.operationId?.trim() || randomUUID(),
      collectionId: resolved.collectionId,
      baseRevision: input.baseRevision ?? null,
      command: { type: "note_type.delete", payload: { id: input.noteTypeId } },
    },
    { actorUserId: userId },
  );
  if (!res.ok) {
    return mapCommandFailure(res);
  }
  return { ok: true, status: 200, data: { noteTypeId: input.noteTypeId }, receipt: res.receipt };
}
