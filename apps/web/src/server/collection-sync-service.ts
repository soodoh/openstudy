import {
  executeCollectionCommand,
  type OpenStudyDatabase,
  pullCollectionChanges,
} from "@openstudy/db";
import {
  type CollectionCursor,
  type CollectionPull,
  isSupportedPendingChange,
  isValidEntityId,
  LEGACY_COLLECTION_PULL_VERSION,
  OFFLINE_MEDIA_UPLOAD_VERSION,
  offlineCommandEnvelope,
} from "@openstudy/domain";
import { resolveMutationCollectionId, resolveUserCollectionId } from "./collection-access";
import { mapCommandFailure } from "./route-helpers";
import type { CollectionMutationResult, CollectionQueryResult } from "./runtime-registry";

const forbidden = {
  ok: false,
  status: 403,
  error: "You do not have access to this Collection.",
} as const;

export function getUserCollectionChanges(
  database: OpenStudyDatabase,
  userId: string,
  cursor: CollectionCursor,
  /** Pull format the browser can apply; absent for shells older than the `version` parameter. */
  version: number = LEGACY_COLLECTION_PULL_VERSION,
): CollectionQueryResult<CollectionPull> {
  if (
    !isValidEntityId(cursor.collectionId) ||
    !Number.isSafeInteger(cursor.revision) ||
    cursor.revision < 0
  ) {
    return { ok: false, status: 400, error: "A valid Collection checkpoint is required." };
  }
  const access = resolveUserCollectionId(database, userId);
  if (!access.ok) return access;
  if (cursor.collectionId !== access.collectionId) return forbidden;
  const data = pullCollectionChanges(database, userId, cursor, version);
  return data ? { ok: true, data } : forbidden;
}

export function applyUserOfflineChange(
  database: OpenStudyDatabase,
  userId: string,
  input: unknown,
  now?: number,
): CollectionMutationResult<null> {
  // A Media Asset upload carries its bytes through the multipart offline upload route.
  if (!isSupportedPendingChange(input) || input.version === OFFLINE_MEDIA_UPLOAD_VERSION) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_COMMAND",
      error: "Unsupported Pending Change.",
    };
  }
  const access = resolveMutationCollectionId(database, userId);
  if (!access.ok) return access;
  if (input.collectionId !== access.collectionId) return { ...forbidden, code: "FORBIDDEN" };
  const result = executeCollectionCommand(database, offlineCommandEnvelope(input), {
    actorUserId: userId,
    offlineSyncEpoch: input.syncEpoch,
    now,
  });
  return result.ok
    ? { ok: true, status: 200, receipt: result.receipt, data: null }
    : mapCommandFailure(result);
}
