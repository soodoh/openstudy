import { randomUUID } from "node:crypto";
import {
  extractMediaAssetIdsFromNote,
  extractMediaAssetIdsFromNoteType,
} from "@openstudy/card-runtime";
import {
  executeCollectionCommand,
  getMediaAssetsByIds,
  getNoteTypesWorkspace,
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
  NoteTypesWorkspaceData,
  UpdateNoteTypeRequest,
} from "./runtime-registry";

export function getUserNoteTypesWorkspace(
  database: OpenStudyDatabase,
  config: InstanceConfig,
  userId: string,
  now?: number,
): CollectionQueryResult<NoteTypesWorkspaceData> {
  const resolved = resolveUserCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }

  const workspace = getNoteTypesWorkspace(database, resolved.collectionId);
  if (!workspace) {
    return { ok: false, status: 404, error: "Collection not found." };
  }

  const assetIdsToSign = new Set<string>();
  for (const asset of workspace.staticMediaAssets) {
    assetIdsToSign.add(asset.id);
  }
  for (const nt of workspace.noteTypes) {
    for (const id of extractMediaAssetIdsFromNoteType(nt)) {
      assetIdsToSign.add(id);
    }
    const usage = workspace.usageByNoteTypeId[nt.id];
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
    },
    userId,
    resolved.collectionId,
    ids,
    now,
  );

  const ownedAssets = getMediaAssetsByIds(database, resolved.collectionId, ids);
  const mediaMimeTypes: Record<string, string> = {};
  for (const [assetId, asset] of ownedAssets.entries()) {
    mediaMimeTypes[assetId] = asset.mimeType;
  }

  return {
    ok: true,
    data: {
      ...workspace,
      mediaUrls: signed.urls,
      mediaUrlsExpiresAt: signed.expiresAt,
      mediaMimeTypes,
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
