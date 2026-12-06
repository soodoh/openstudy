import {
  type OpenStudyDatabase,
  readCollectionReseed,
  readCollectionSnapshot,
} from "@openstudy/db";
import {
  type CollectionReseed,
  type CollectionSnapshot,
  isSupportedPendingNoteChange,
  isValidEntityId,
  MAX_PENDING_CHANGES,
} from "@openstudy/domain";
import { resolveUserCollectionId } from "./collection-access";
import type { CollectionQueryResult } from "./runtime-registry";

export function getUserCollectionSnapshot(
  database: OpenStudyDatabase,
  userId: string,
  instanceOrigin: string,
): CollectionQueryResult<CollectionSnapshot> {
  const access = resolveUserCollectionId(database, userId);
  if (!access.ok) return access;
  const snapshot = readCollectionSnapshot(database, {
    collectionId: access.collectionId,
    userId,
    instanceOrigin,
  });
  return snapshot
    ? { ok: true, data: snapshot }
    : { ok: false, status: 404, error: "Collection not found." };
}

export function reseedUserCollection(
  database: OpenStudyDatabase,
  userId: string,
  instanceOrigin: string,
  input: unknown,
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
  const access = resolveUserCollectionId(database, userId);
  if (!access.ok) return access;
  if (collectionId !== access.collectionId)
    return { ok: false, status: 403, error: "You do not have access to this Collection." };
  const data = readCollectionReseed(
    database,
    { userId, collectionId, instanceOrigin },
    syncEpoch,
    pending.filter(isSupportedPendingNoteChange),
  );
  return data ? { ok: true, data } : { ok: false, status: 404, error: "Collection not found." };
}
