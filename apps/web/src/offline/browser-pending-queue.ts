import { createPendingQueue } from "./pending-queue";
import { replicaAccess } from "./replica";

/** The browser's Pending Change queue over IndexedDB. */
const queue = createPendingQueue({
  access: replicaAccess,
  now: Date.now,
  // The editors still start their own sync after saving.
  requestSync: () => {},
});

/** Saves one planner's Pending Changes on this device (`pending-plans.ts`). */
export const enqueuePendingChanges = queue.enqueue;

/** Sync Hub's resolution of a saved Pending Change. */
export const resolveOfflineChange = queue.resolve;
