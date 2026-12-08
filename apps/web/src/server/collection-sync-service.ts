import { executeCollectionCommand, pullCollectionChanges } from "@openstudy/db";
import {
  type CollectionCursor,
  type CollectionPull,
  isSupportedPendingChange,
  isValidEntityId,
  LEGACY_COLLECTION_PULL_VERSION,
  OFFLINE_MEDIA_UPLOAD_VERSION,
  offlineCommandEnvelope,
} from "@openstudy/domain";
import type { CollectionContext } from "./collection-context";
import { mapCommandFailure } from "./route-helpers";
import type { CollectionMutationResult, CollectionQueryResult } from "./runtime-registry";

const forbidden = {
  ok: false,
  status: 403,
  error: "You do not have access to this Collection.",
} as const;

export function getUserCollectionChanges(
  ctx: CollectionContext,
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
  if (cursor.collectionId !== ctx.collectionId) return forbidden;
  const data = pullCollectionChanges(ctx.database, ctx.userId, cursor, version);
  return data ? { ok: true, data } : forbidden;
}

/**
 * Replays one uploaded Pending Change. The one service that does not use `ctx.run`: it runs the
 * device's own immutable envelope (operation ID, checkpoint, sync epoch) as the context's User.
 */
export function applyUserOfflineChange(
  ctx: CollectionContext,
  input: unknown,
  now: number = ctx.now,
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
  if (input.collectionId !== ctx.collectionId) return { ...forbidden, code: "FORBIDDEN" };
  const result = executeCollectionCommand(ctx.database, offlineCommandEnvelope(input), {
    actorUserId: ctx.userId,
    offlineSyncEpoch: input.syncEpoch,
    now,
  });
  return result.ok
    ? { ok: true, status: 200, receipt: result.receipt, data: null }
    : mapCommandFailure(result);
}
