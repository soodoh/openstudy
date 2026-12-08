import {
  ensureUserCollectionSeeded,
  getCollectionByUserId,
  hasMissingBuiltInNoteTypes,
  type OpenStudyDatabase,
} from "@openstudy/db";
import { isUserActive } from "./collection-context";
import type { CollectionMutationResult } from "./runtime-registry";

export { isUserActive, readUserAccessStatus } from "./collection-context";

export type CollectionMutationFailure = Extract<CollectionMutationResult<never>, { ok: false }>;

export function resolveUserCollectionId(
  database: OpenStudyDatabase,
  userId: string,
):
  | { readonly ok: true; readonly collectionId: string }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
    } {
  if (!isUserActive(database, userId)) {
    return { ok: false, status: 403, error: "Active User required." };
  }
  const existing = getCollectionByUserId(database, userId);
  if (existing) {
    if (hasMissingBuiltInNoteTypes(database, existing.id)) {
      ensureUserCollectionSeeded(database, userId);
    }
    return { ok: true, collectionId: existing.id };
  }
  const seeded = ensureUserCollectionSeeded(database, userId);
  return { ok: true, collectionId: seeded.collectionId };
}

export function resolveMutationCollectionId(
  database: OpenStudyDatabase,
  userId: string,
): { readonly ok: true; readonly collectionId: string } | CollectionMutationFailure {
  const resolved = resolveUserCollectionId(database, userId);
  if (!resolved.ok) {
    return {
      ok: false,
      status: resolved.status,
      code: resolved.status === 403 ? "FORBIDDEN" : "COLLECTION_NOT_FOUND",
      error: resolved.error,
    };
  }
  return resolved;
}
