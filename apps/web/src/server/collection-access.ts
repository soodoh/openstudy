import {
  ensureUserCollectionSeeded,
  getCollectionByUserId,
  type OpenStudyDatabase,
} from "@openstudy/db";

export function isUserActive(database: OpenStudyDatabase, userId: string): boolean {
  const row = database.sqlite
    .query<{ disabled_at: number | null }, [string]>(
      "SELECT disabled_at FROM user WHERE id = ? LIMIT 1",
    )
    .get(userId);
  return Boolean(row && row.disabled_at === null);
}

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
    return { ok: true, collectionId: existing.id };
  }
  const seeded = ensureUserCollectionSeeded(database, userId);
  return { ok: true, collectionId: seeded.collectionId };
}
