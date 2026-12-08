import { readCollectionReseed, readCollectionSnapshot } from "@openstudy/db";
import {
  type CollectionReseed,
  type CollectionSnapshot,
  isSupportedPendingChange,
  isValidEntityId,
  MAX_PENDING_CHANGES,
} from "@openstudy/domain";
import type { CollectionContext } from "./collection-context";
import type { CollectionQueryResult } from "./runtime-registry";

export function getUserCollectionSnapshot(
  ctx: CollectionContext,
  instanceOrigin: string,
  mediaUploadLimitBytes?: number,
): CollectionQueryResult<CollectionSnapshot> {
  const snapshot = readCollectionSnapshot(ctx.database, {
    collectionId: ctx.collectionId,
    userId: ctx.userId,
    instanceOrigin,
  });
  return snapshot
    ? { ok: true, data: withInstanceLimits(snapshot, mediaUploadLimitBytes) }
    : { ok: false, status: 404, error: "Collection not found." };
}

/** Instance limits are configuration, not Collection data, so they ride along with each read. */
function withInstanceLimits(
  snapshot: CollectionSnapshot,
  mediaUploadLimitBytes: number | undefined,
): CollectionSnapshot {
  return mediaUploadLimitBytes === undefined ? snapshot : { ...snapshot, mediaUploadLimitBytes };
}

export function reseedUserCollection(
  ctx: CollectionContext,
  instanceOrigin: string,
  input: unknown,
  mediaUploadLimitBytes?: number,
): CollectionQueryResult<CollectionReseed> {
  const invalid = {
    ok: false,
    status: 400,
    error: "Invalid Collection recovery request.",
  } as const;
  if (typeof input !== "object" || input === null) return invalid;
  const { collectionId, syncEpoch, pending } = input as {
    collectionId?: unknown;
    syncEpoch?: unknown;
    pending?: unknown;
  };
  if (
    !isValidEntityId(collectionId) ||
    (syncEpoch !== undefined && !isValidEntityId(syncEpoch)) ||
    !Array.isArray(pending) ||
    pending.length > MAX_PENDING_CHANGES
  )
    return invalid;
  if (collectionId !== ctx.collectionId)
    return { ok: false, status: 403, error: "You do not have access to this Collection." };
  const data = readCollectionReseed(
    ctx.database,
    { userId: ctx.userId, collectionId, instanceOrigin },
    syncEpoch,
    pending.filter(isSupportedPendingChange),
  );
  return data
    ? {
        ok: true,
        data: { ...data, snapshot: withInstanceLimits(data.snapshot, mediaUploadLimitBytes) },
      }
    : { ok: false, status: 404, error: "Collection not found." };
}
