import { createPendingQueue } from "./pending-queue";
import { replicaAccess } from "./replica";
import { syncOfflineCollection } from "./replica-sync";

/** The browser's Pending Change queue over IndexedDB; every save starts an upload while online. */
const queue = createPendingQueue({
  access: replicaAccess,
  now: Date.now,
  requestSync(userId) {
    // A save may come after the active pass has read the queue.
    if (navigator.onLine) void syncOfflineCollection(userId, { afterCurrent: true });
  },
});

/** Saves one planner's Pending Changes on this device (`pending-plans.ts`). */
export const enqueuePendingChanges = queue.enqueue;

/** Sync Hub's resolution of a saved Pending Change. */
export const resolveOfflineChange = queue.resolve;
