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

/** A replacement changes the generation but retains receipts from this Instance history. */
export function sharesInstanceHistory(previous: string, current: string): boolean {
  // The generation is assigned by this module's schema and Replace (never contains a colon).
  const generationBoundary = current.lastIndexOf(":");
  return (
    previous.lastIndexOf(":") === generationBoundary &&
    previous.slice(0, generationBoundary) === current.slice(0, generationBoundary)
  );
}
