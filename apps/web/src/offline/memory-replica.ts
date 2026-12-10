// Test-only: the replica's second storage adapter, a `Map` with IndexedDB's transaction rules, and
// a host whose cookies, origin, Web Locks, open editors and snapshot download a test controls.
import type { CollectionSnapshot } from "@openstudy/domain";
import type { DownloadedMediaState } from "./downloaded-media-store";
import { OfflineCollectionBusyError } from "./editor-lock";
import { localSignOutCookie, OFFLINE_USER_COOKIE, offlineRevocationCookie } from "./identity";
import { createReplicaLifecycle, type ReplicaLifecycleHost } from "./replica-lifecycle";
import {
  type RecordKey,
  type ReplicaDatabase,
  type ReplicaMode,
  type ReplicaRecords,
  replicaStore,
} from "./replica-store";
import type { OfflineSyncLedger } from "./sync-ledger";

export interface MemoryReplicaDatabase {
  readonly database: ReplicaDatabase;
  /** The next commit fails with `error`, for example a `QuotaExceededError` DOMException. */
  failNextCommit(error: unknown): void;
  /** `put` of a key matching `match` throws `error` synchronously, like the e2e patches. */
  failPut(match: (key: RecordKey) => boolean, error: unknown, times?: number): void;
  /** The committed value at `key`. */
  peek(key: RecordKey): unknown;
  /** Every committed key. */
  keys(): RecordKey[];
  /** Transactions that committed. */
  readonly commits: number;
}

const id = (key: RecordKey) => JSON.stringify(key);

function extendsPrefix(key: RecordKey, prefix: RecordKey) {
  return key.length > prefix.length && prefix.every((part, index) => key[index] === part);
}

function inactive() {
  return new DOMException("The transaction has finished.", "TransactionInactiveError");
}

/**
 * Commits only after work settles with no `get` callback outstanding. A throw, a rejection,
 * `abort()` or `failNextCommit` discards every write. Transactions run one at a time, and `get`
 * callbacks run as FIFO microtasks; values are structured-cloned on the way in and out.
 */
export function memoryReplicaDatabase(): MemoryReplicaDatabase {
  const saved = new Map<string, { readonly key: RecordKey; readonly value: unknown }>();
  let commitFailure: { readonly error: unknown } | undefined;
  const putFailures: { match: (key: RecordKey) => boolean; error: unknown; times: number }[] = [];
  let queue: Promise<unknown> = Promise.resolve();
  let commits = 0;

  function run<T>(
    mode: ReplicaMode,
    work: (records: ReplicaRecords) => T | Promise<T>,
  ): Promise<Awaited<T>> {
    return new Promise<Awaited<T>>((resolve, reject) => {
      const staged = new Map(saved);
      let outstanding = 0;
      let settled = false;
      let finished = false;
      let result: Awaited<T>;

      function fail(error: unknown) {
        if (finished) return;
        finished = true;
        reject(error);
      }
      function maybeCommit() {
        if (finished || !settled || outstanding) return;
        finished = true;
        if (commitFailure) {
          const { error } = commitFailure;
          commitFailure = undefined;
          reject(error);
          return;
        }
        saved.clear();
        for (const [key, entry] of staged) saved.set(key, entry);
        commits++;
        resolve(result);
      }
      function writable() {
        if (finished) throw inactive();
        if (mode === "readonly")
          throw new DOMException("The transaction is read-only.", "ReadOnlyError");
      }

      const records: ReplicaRecords = {
        get(key, then) {
          if (finished) throw inactive();
          const found = staged.get(id(key));
          const value = found ? structuredClone(found.value) : undefined;
          outstanding++;
          queueMicrotask(() => {
            outstanding--;
            if (finished) return;
            try {
              then(value);
            } catch (error) {
              fail(error);
              return;
            }
            maybeCommit();
          });
        },
        put(key, value) {
          writable();
          const failure = putFailures.find(({ match, times }) => times > 0 && match(key));
          if (failure) {
            failure.times--;
            throw failure.error;
          }
          staged.set(id(key), { key: [...key], value: structuredClone(value) });
        },
        delete(key) {
          writable();
          staged.delete(id(key));
        },
        deleteUnder(prefix) {
          writable();
          for (const [key, entry] of staged) {
            if (extendsPrefix(entry.key, prefix)) staged.delete(key);
          }
        },
        abort() {
          if (finished) throw inactive();
          fail(new Error("Offline transaction aborted."));
        },
      };

      try {
        Promise.resolve(work(records)).then((value) => {
          result = value as Awaited<T>;
          settled = true;
          maybeCommit();
        }, fail);
      } catch (error) {
        fail(error);
      }
    });
  }

  return {
    database: {
      transact(mode, work) {
        const next = queue.then(() => run(mode, work));
        queue = next.catch(() => {});
        return next;
      },
    },
    failNextCommit(error) {
      commitFailure = { error };
    },
    failPut(match, error, times = 1) {
      putFailures.push({ match, error, times });
    },
    peek: (key) => {
      const found = saved.get(id(key));
      return found && structuredClone(found.value);
    },
    keys: () => [...saved.values()].map(({ key }) => key),
    get commits() {
      return commits;
    },
  };
}

export const TEST_USER_ID = "learner";
export const TEST_ORIGIN = "https://openstudy.test";

/** An offline grant for `userId`: `<userId>:<nonce>.<signature>`. */
export function testGrant(userId = TEST_USER_ID, nonce = crypto.randomUUID()): string {
  return `${userId}:${nonce}.signature`;
}

/** The cookies a browser holds for `grant`, optionally locked or signed out on this device. */
export function grantCookies(
  grant: string,
  state: { readonly locked?: boolean; readonly signedOut?: boolean } = {},
): string {
  const cookies = [`${OFFLINE_USER_COOKIE}=${encodeURIComponent(grant)}`];
  if (state.locked) cookies.push(`${offlineRevocationCookie(grant)}=1`);
  if (state.signedOut) cookies.push(`${localSignOutCookie(grant)}=1`);
  return cookies.join("; ");
}

export interface MemoryReplicaHost extends ReplicaLifecycleHost {
  readonly memory: MemoryReplicaDatabase;
  /** The grant the host's cookies started with. */
  readonly grant: string;
  /** Mutable: sign out, lock, or switch grant in a test. */
  cookieJar: string;
  /** Mutable: whether the browser offers Web Locks. */
  locks: boolean;
  /** Mutable: `location.origin`. */
  location: string;
  readonly notified: { replica: number; downloadedMedia: number };
  /** Runs after each downloaded-media notification, before a quota retry. */
  onDownloadedMediaNotified?: () => void;
  /**
   * Mutable: editors open in any tab. Like the browser's editor lock, a replica replacement
   * (`withoutEditors`) refuses while one is open or another replacement runs.
   */
  openEditors: number;
  /** Mutable: answers `GET /api/collection/snapshot`; rejects (offline) by default. */
  snapshotResponse: () => Promise<Response>;
}

export function memoryReplicaHost(
  options: { readonly userId?: string; readonly origin?: string; readonly locks?: boolean } = {},
): MemoryReplicaHost {
  const memory = memoryReplicaDatabase();
  const grant = testGrant(options.userId);
  let replacing = false;
  const host: MemoryReplicaHost = {
    memory,
    database: memory.database,
    grant,
    cookieJar: grantCookies(grant),
    locks: options.locks ?? true,
    location: options.origin ?? TEST_ORIGIN,
    notified: { replica: 0, downloadedMedia: 0 },
    cookies: () => host.cookieJar,
    origin: () => host.location,
    canLock: () => host.locks,
    notifyReplica() {
      host.notified.replica++;
    },
    notifyDownloadedMedia() {
      host.notified.downloadedMedia++;
      host.onDownloadedMediaNotified?.();
    },
    openEditors: 0,
    snapshotResponse: () => Promise.reject(new TypeError("Failed to fetch")),
    async withoutEditors(change) {
      if (replacing || host.openEditors > 0) throw new OfflineCollectionBusyError();
      replacing = true;
      try {
        return await change();
      } finally {
        replacing = false;
      }
    },
    downloadSnapshot: () => host.snapshotResponse(),
    prepareShell: async () => {},
  };
  return host;
}

/** The replica lifecycle (pull, reseed, seed, clear, recover) over a memory host. */
export function memoryReplica(host: MemoryReplicaHost = memoryReplicaHost()) {
  return createReplicaLifecycle(host);
}

export interface SeedOptions {
  readonly generation?: string;
  readonly writesAllowed?: boolean;
  readonly state?: "ready" | "seeding";
  /** Downloaded copies by asset ID; their sizes are recorded in the downloaded-media state. */
  readonly downloadedCopies?: ReadonlyMap<string, Blob>;
  /** Saved bytes of Media Assets attached on this device, by asset ID. */
  readonly pendingMedia?: ReadonlyMap<string, Blob>;
}

/** Seeds the host User's slot: the active record, snapshot, ledger, and media. */
export async function seedReadyReplica(
  host: MemoryReplicaHost,
  snapshot: CollectionSnapshot,
  ledger: OfflineSyncLedger = { pending: [], verified: [] },
  options: SeedOptions = {},
): Promise<{ readonly generation: string }> {
  const generation = options.generation ?? crypto.randomUUID();
  const userId = snapshot.collection.userId;
  await host.database.transact("readwrite", (records) => {
    const store = replicaStore(records, userId);
    store.putActive(
      options.state === "seeding"
        ? { state: "seeding", generation, userId }
        : {
            state: "ready",
            generation,
            userId,
            grant: host.grant,
            writesAllowed: options.writesAllowed ?? true,
          },
    );
    store.putSnapshot(snapshot);
    store.putLedger(ledger, ledger);
    for (const [assetId, blob] of options.pendingMedia ?? []) store.pendingMedia.put(assetId, blob);
    const copies = options.downloadedCopies ?? new Map<string, Blob>();
    for (const [assetId, blob] of copies) store.downloadedMedia.storeCopy(assetId, blob);
    if (copies.size) {
      store.downloadedMedia.save({
        budgetBytes: 250 * 1024 ** 2,
        copies: new Map([...copies].map(([assetId, blob]) => [assetId, blob.size])),
        decks: new Map(),
      } satisfies DownloadedMediaState);
    }
  });
  return { generation };
}
