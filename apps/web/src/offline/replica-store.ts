import type { CollectionSnapshot } from "@openstudy/domain";
import {
  type ReplicaDownloadedMediaStore,
  replicaDownloadedMediaStore,
} from "./downloaded-media-store";
import { heldMediaAssetIds } from "./local-media-assets";
import { type OfflineSyncLedger, readSyncLedger } from "./sync-ledger";

export type ReplicaMode = "readonly" | "readwrite";
/** `[userId, name, ...ids]`. */
export type RecordKey = readonly string[];

/** One object store's records inside one transaction. */
export interface ReplicaRecords {
  /**
   * Answers through a callback, in the order the gets were issued, so IndexedDB keeps the
   * transaction open. A throw from `then` aborts the transaction with that error.
   */
  get(key: RecordKey, then: (value: unknown) => void): void;
  /** May throw synchronously, for example a `QuotaExceededError`. */
  put(key: RecordKey, value: unknown): void;
  delete(key: RecordKey): void;
  /** Deletes every record whose key extends `prefix`, never `prefix` itself. */
  deleteUnder(prefix: RecordKey): void;
  /** Ends the transaction; nothing it wrote is kept. */
  abort(): void;
}

/** The replica's storage: one IndexedDB object store in the browser, a `Map` in tests. */
export interface ReplicaDatabase {
  /**
   * Runs `work` in one transaction and resolves with its result after commit. Rejects, keeping
   * nothing, if work throws, rejects or aborts, or if the commit fails. A synchronous error thrown
   * by work (or by a `get` callback) is the rejection reason, ahead of the abort error. Work must
   * issue every request synchronously or from a `get` callback, never after awaiting anything else:
   * IndexedDB commits a transaction as soon as no request is outstanding.
   */
  transact<T>(
    mode: ReplicaMode,
    work: (records: ReplicaRecords) => T | Promise<T>,
  ): Promise<Awaited<T>>;
}

const databaseName = "openstudy-offline";
const storeName = "collection";
const activeKey = "active";
const snapshotKey = "snapshot";
const syncKey = "pending-note-edit";
const replicaKeys = [activeKey, snapshotKey, syncKey] as const;

/** The BroadcastChannel that tells other tabs the replica changed. */
export const replicaChannel = databaseName;

export type Replica = { readonly generation: string; readonly userId: string } & (
  | { readonly state: "seeding" }
  | {
      readonly state: "ready";
      readonly grant: string;
      readonly writesAllowed?: boolean;
      readonly replicaId?: string;
    }
);

export type ReadyReplica = Extract<Replica, { state: "ready" }>;

function openReplica(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 2);
    request.onupgradeneeded = ({ oldVersion }) => {
      if (oldVersion === 0) {
        request.result.createObjectStore(storeName);
        return;
      }
      const store = request.transaction?.objectStore(storeName);
      if (!store) return;
      const owner = store.get(activeKey);
      owner.onsuccess = () => {
        const previous = owner.result as Replica | undefined;
        for (const key of replicaKeys) {
          const legacy = store.get(key);
          legacy.onsuccess = () => {
            if (previous && legacy.result !== undefined) {
              store.put(legacy.result, [previous.userId, key]);
            }
            store.delete(key);
          };
        }
      };
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** False where this browser offers no IndexedDB, so no replica can exist. */
export function hasReplicaStorage(): boolean {
  return typeof indexedDB !== "undefined";
}

/** The browser adapter: the `collection` object store of the `openstudy-offline` database. */
export const indexedDbReplicaDatabase: ReplicaDatabase = {
  async transact<T>(
    mode: ReplicaMode,
    work: (records: ReplicaRecords) => T | Promise<T>,
  ): Promise<Awaited<T>> {
    const db = await openReplica();
    try {
      return await new Promise<Awaited<T>>((resolve, reject) => {
        const transaction = db.transaction(storeName, mode);
        const store = transaction.objectStore(storeName);
        let failed = false;
        let workError: unknown;
        function fail(error: unknown) {
          if (failed) return;
          failed = true;
          workError = error;
          try {
            transaction.abort();
          } catch {
            // Already committed or aborted: the result promise already reports `error`.
          }
        }
        const records: ReplicaRecords = {
          get(key, then) {
            const request = store.get([...key]);
            request.onsuccess = () => {
              try {
                then(request.result);
              } catch (error) {
                fail(error);
              }
            };
          },
          put: (key, value) => void store.put(value, [...key]),
          delete: (key) => void store.delete([...key]),
          deleteUnder: (prefix) =>
            void store.delete(IDBKeyRange.bound([...prefix], [...prefix, []], true, true)),
          abort: () => transaction.abort(),
        };
        let result: Promise<Awaited<T>>;
        try {
          result = Promise.resolve(work(records)) as Promise<Awaited<T>>;
          result.catch(fail);
        } catch (error) {
          result = Promise.reject(error);
          result.catch(() => {});
          fail(error);
        }
        transaction.oncomplete = () => resolve(result);
        transaction.onabort = () =>
          reject(
            failed ? workError : (transaction.error ?? new Error("Offline transaction aborted.")),
          );
      });
    } finally {
      db.close();
    }
  },
};

/**
 * Bytes of Media Assets attached offline, keyed by asset ID. They live outside the downloaded
 * media range, so reclaiming disposable copies never touches them.
 */
function pendingMediaStore(records: ReplicaRecords, userId: string) {
  const prefix = [userId, "pending-media"];
  return {
    put: (assetId: string, blob: Blob) => records.put([...prefix, assetId], blob),
    /** Answers with the saved bytes, or `undefined` when none are saved. */
    get: (assetId: string, then: (blob: Blob | undefined) => void) =>
      records.get([...prefix, assetId], (value) => then(value instanceof Blob ? value : undefined)),
    delete: (assetId: string) => records.delete([...prefix, assetId]),
    clear: () => records.deleteUnder(prefix),
  };
}

/** One User's slot: the active record, the snapshot, the sync ledger, and media bytes. */
export function replicaStore(records: ReplicaRecords, userId: string) {
  const downloadedMedia: ReplicaDownloadedMediaStore = replicaDownloadedMediaStore(records, userId);
  const pendingMedia = pendingMediaStore(records, userId);
  return {
    downloadedMedia,
    pendingMedia,
    getActive: (then: (active: Replica | undefined) => void) =>
      records.get([userId, activeKey], (value) => then(value as Replica | undefined)),
    getSnapshot: (then: (snapshot: CollectionSnapshot | undefined) => void) =>
      records.get([userId, snapshotKey], (value) => then(value as CollectionSnapshot | undefined)),
    /** The saved ledger, upgraded from the single-edit layout when needed. */
    getLedger: (then: (ledger: OfflineSyncLedger) => void) =>
      records.get([userId, syncKey], (value) =>
        then(readSyncLedger(value as OfflineSyncLedger | undefined)),
      ),
    putActive: (active: Replica) => records.put([userId, activeKey], active),
    putSnapshot: (snapshot: CollectionSnapshot) => records.put([userId, snapshotKey], snapshot),
    /**
     * The only ledger write. Publishes `next` and drops the bytes of uploads that left the queue
     * once no pending change still depends on them.
     */
    putLedger(previous: OfflineSyncLedger, next: OfflineSyncLedger) {
      const kept = heldMediaAssetIds(next);
      for (const assetId of heldMediaAssetIds(previous)) {
        if (!kept.has(assetId)) pendingMedia.delete(assetId);
      }
      records.put([userId, syncKey], next);
    },
    clear: () => {
      for (const key of replicaKeys) records.delete([userId, key]);
      downloadedMedia.clear();
      pendingMedia.clear();
    },
    abort: () => records.abort(),
  };
}

export type ReplicaStore = ReturnType<typeof replicaStore>;
