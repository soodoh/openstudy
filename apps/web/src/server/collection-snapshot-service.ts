import { type OpenStudyDatabase, readCollectionSnapshot } from "@openstudy/db";
import type { CollectionSnapshot } from "@openstudy/domain";
import { resolveUserCollectionId } from "./collection-access";
import type { CollectionQueryResult } from "./runtime-registry";

export function getUserCollectionSnapshot(
  database: OpenStudyDatabase,
  userId: string,
  instanceOrigin: string,
  syncEpoch: string,
): CollectionQueryResult<CollectionSnapshot> {
  const access = resolveUserCollectionId(database, userId);
  if (!access.ok) return access;
  const snapshot = readCollectionSnapshot(database, {
    collectionId: access.collectionId,
    userId,
    instanceOrigin,
  });
  return snapshot
    ? { ok: true, data: { ...snapshot, cursor: { ...snapshot.cursor, syncEpoch } } }
    : { ok: false, status: 404, error: "Collection not found." };
}
