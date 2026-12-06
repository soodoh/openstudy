import {
  executeCollectionCommand,
  type OpenStudyDatabase,
  pullCollectionChanges,
} from "@openstudy/db";
import {
  type CollectionCursor,
  type CollectionPull,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  isSupportedPendingNoteChange,
  isValidEntityId,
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
  syncEpoch: string,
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
  if (cursor.syncEpoch !== syncEpoch) return { ok: true, data: { kind: "reseed-required" } };
  const data = pullCollectionChanges(database, userId, cursor);
  return data ? { ok: true, data } : forbidden;
}

export function applyUserOfflineNoteEdit(
  database: OpenStudyDatabase,
  userId: string,
  input: unknown,
  syncEpoch: string,
): CollectionMutationResult<null> {
  if (!isSupportedPendingNoteChange(input)) {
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
  if (input.syncEpoch !== syncEpoch) {
    return {
      ok: false,
      status: 409,
      code: "STALE_BASE_REVISION",
      error: "The offline Collection checkpoint is no longer valid.",
    };
  }
  const result = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: input.operationId,
      collectionId: access.collectionId,
      baseRevision: input.baseRevision,
      command: input.command,
    },
    { actorUserId: userId },
  );
  return result.ok
    ? { ok: true, status: 200, receipt: result.receipt, data: null }
    : mapCommandFailure(result);
}
