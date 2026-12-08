import { eq } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import { collectionSyncGenerations, instanceSyncHistory } from "./schema";

// Bump when a migration or protocol change makes earlier replica history incompatible.
const historyVersion = "r1";

/** A sync epoch's parts: `${historyVersion}:${marker}:${generation}`. */
interface SyncEpochParts {
  readonly historyVersion: string;
  readonly marker: string;
  /** Assigned by this module's schema and Replace; never contains a colon. */
  readonly generation: string;
}

function formatSyncEpoch({ historyVersion, marker, generation }: SyncEpochParts): string {
  return `${historyVersion}:${marker}:${generation}`;
}

/** Splits at the first and last colon; null when the epoch has fewer than two. */
function parseSyncEpoch(epoch: string): SyncEpochParts | null {
  const formatBoundary = epoch.indexOf(":");
  const generationBoundary = epoch.lastIndexOf(":");
  if (formatBoundary === -1 || formatBoundary === generationBoundary) return null;
  return {
    historyVersion: epoch.slice(0, formatBoundary),
    marker: epoch.slice(formatBoundary + 1, generationBoundary),
    generation: epoch.slice(generationBoundary + 1),
  };
}

/** Read in the transaction that pins the Collection's generation and revision. */
export function readSyncEpoch(connection: OpenStudyDatabase, collectionId: string): string {
  const row = connection.db
    .select({
      marker: instanceSyncHistory.marker,
      generation: collectionSyncGenerations.generation,
    })
    .from(instanceSyncHistory)
    .leftJoin(collectionSyncGenerations, eq(collectionSyncGenerations.collectionId, collectionId))
    .where(eq(instanceSyncHistory.id, 1))
    .get();
  if (!row?.marker) throw new Error("Instance sync history is not initialized.");
  return formatSyncEpoch({
    historyVersion,
    marker: row.marker,
    generation: row.generation ?? "initial",
  });
}

/**
 * Cold-restore preparation (ADR-0012): start a new Instance sync history so checkpoints and
 * receipts from before the restore can never match a revision the restored database reuses.
 */
export function rotateInstanceSyncHistory(connection: OpenStudyDatabase): string {
  const marker = crypto.randomUUID().replaceAll("-", "");
  connection.db
    .insert(instanceSyncHistory)
    .values({ id: 1, marker })
    .onConflictDoUpdate({ target: instanceSyncHistory.id, set: { marker } })
    .run();
  return marker;
}

/** A replacement changes the generation but retains receipts from this Instance history. */
export function sharesInstanceHistory(previous: string, current: string): boolean {
  const before = parseSyncEpoch(previous);
  const now = parseSyncEpoch(current);
  return (
    before !== null &&
    now !== null &&
    before.historyVersion === now.historyVersion &&
    before.marker === now.marker
  );
}

/**
 * The current history began when restore-prep gave this Collection's restored data a new marker
 * (ADR-0012). Checkpoints from before the restore no longer identify a valid revision.
 */
export function restoredInstanceHistory(previous: string, current: string): boolean {
  const before = parseSyncEpoch(previous);
  const now = parseSyncEpoch(current);
  return (
    before !== null &&
    now !== null &&
    before.historyVersion === now.historyVersion &&
    before.marker !== now.marker &&
    before.generation === now.generation
  );
}
