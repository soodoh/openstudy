import { eq } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import { collectionSyncGenerations, instanceSyncHistory } from "./schema";

// Bump when a migration or protocol change makes earlier replica history incompatible.
const historyVersion = "r1";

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
  return `${historyVersion}:${row.marker}:${row.generation ?? "initial"}`;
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
  // The generation is assigned by this module's schema and Replace (never contains a colon).
  const generationBoundary = current.lastIndexOf(":");
  return (
    previous.lastIndexOf(":") === generationBoundary &&
    previous.slice(0, generationBoundary) === current.slice(0, generationBoundary)
  );
}

/**
 * The current history began when restore-prep gave this Collection's restored data a new marker
 * (ADR-0012). Checkpoints from before the restore no longer identify a valid revision.
 */
export function restoredInstanceHistory(previous: string, current: string): boolean {
  const formatBoundary = current.indexOf(":");
  const generationBoundary = current.lastIndexOf(":");
  return (
    !sharesInstanceHistory(previous, current) &&
    previous.indexOf(":") === formatBoundary &&
    previous.slice(0, formatBoundary) === current.slice(0, formatBoundary) &&
    previous.slice(previous.lastIndexOf(":")) === current.slice(generationBoundary)
  );
}
