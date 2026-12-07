import type {
  CollectionPull,
  CollectionSnapshot,
  MediaAsset,
  ReplicaRows,
} from "@openstudy/domain";

type PullChanges = Extract<CollectionPull, { kind: "changes" }>;

/** Absent row kinds come from an Instance whose pulls predate them: nothing changed. */
function applyRows<T extends { readonly id: string }>(
  rows: readonly T[],
  changes: ReplicaRows<T> | undefined,
): readonly T[] {
  if (!changes || (!changes.upserts.length && !changes.deletedIds.length)) return rows;
  const next = new Map(rows.map((row) => [row.id, row]));
  for (const id of changes.deletedIds) next.delete(id);
  for (const row of changes.upserts) next.set(row.id, row);
  return [...next.values()];
}

/** The canonical snapshot at the pull's cursor; the caller has already checked `pull.from`. */
export function applyCollectionPull(
  snapshot: CollectionSnapshot,
  pull: PullChanges,
): CollectionSnapshot {
  const { cursor, updatedAt } = pull;
  const changes: Partial<PullChanges> = pull;
  return {
    ...snapshot,
    cursor,
    studyUsage: pull.studyUsage ?? snapshot.studyUsage,
    // Never keep a baseline from an older checkpoint: it may lack a Review just verified.
    todayStats: pull.todayStats,
    collection: {
      ...(changes.collection ?? snapshot.collection),
      revision: cursor.revision,
      updatedAt,
    },
    notes: applyRows(snapshot.notes, pull.notes),
    cards: applyRows(snapshot.cards, pull.cards),
    tags: applyRows(snapshot.tags, pull.tags),
    decks: applyRows(snapshot.decks, changes.decks),
    deckPresets: applyRows(snapshot.deckPresets, changes.deckPresets),
    mediaAssets: applyRows(snapshot.mediaAssets, changes.mediaAssets),
  };
}

/**
 * Daily baselines change at Study Day rollover without a new revision. At the same
 * checkpoint, publish them when the day changes or the replica lacks them.
 */
export function pullRefreshesBaselines(snapshot: CollectionSnapshot, pull: PullChanges): boolean {
  const { studyUsage, todayStats } = pull;
  const usageChanged =
    studyUsage &&
    (studyUsage.studyDay !== snapshot.studyUsage?.studyDay ||
      (studyUsage.byCardId !== undefined && !snapshot.studyUsage?.byCardId));
  const todayChanged =
    todayStats !== undefined && todayStats.currentStudyDay !== snapshot.todayStats?.currentStudyDay;
  return Boolean(usageChanged || todayChanged);
}

/**
 * Media commands can remove and reuse an ID without rotating history. Keep only
 * downloaded copies whose identity still matches the new canonical metadata.
 */
export function keptMediaCopies(
  previous: readonly MediaAsset[],
  next: readonly MediaAsset[],
  copies: Iterable<string>,
): Set<string> {
  const before = new Map(previous.map((asset) => [asset.id, asset]));
  const after = new Map(next.map((asset) => [asset.id, asset]));
  const keep = new Set<string>();
  for (const id of copies) {
    const prior = before.get(id);
    const asset = after.get(id);
    if (
      prior &&
      asset &&
      prior.sha256 === asset.sha256 &&
      prior.mimeType === asset.mimeType &&
      prior.byteSize === asset.byteSize
    )
      keep.add(id);
  }
  return keep;
}
