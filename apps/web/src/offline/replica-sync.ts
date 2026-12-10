import { browserReplica } from "./replica";
import { checkOfflineSession } from "./session";
import { createSyncLoop } from "./sync-loop";
import { fetchSyncTransport } from "./sync-transport";

export function withOfflineSyncLock<T>(run: () => Promise<T>): Promise<T> {
  return navigator.locks ? navigator.locks.request("openstudy-collection-sync", run) : run();
}

const browserSync = createSyncLoop({
  replica: browserReplica,
  pullTransport: fetchSyncTransport,
  uploadTransport: fetchSyncTransport,
  checkSession: checkOfflineSession,
  withSyncLock: withOfflineSyncLock,
});

/** The browser's sync loop over IndexedDB and `fetch` (`sync-loop.ts`). */
export const syncOfflineCollection = browserSync.sync;
