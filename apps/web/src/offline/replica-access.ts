import {
  COLLECTION_SNAPSHOT_VERSION,
  type CollectionCursor,
  type CollectionSnapshot,
  DEFAULT_TIMEZONE_AUTOMATIC,
} from "@openstudy/domain";
import { isStorageQuotaError, type ReplicaDownloadedMediaStore } from "./downloaded-media-store";
import { type OfflineBrowserIdentity, readOfflineIdentity } from "./identity";
import {
  type ReadyReplica,
  type Replica,
  type ReplicaDatabase,
  type ReplicaMode,
  type ReplicaStore,
  replicaStore,
} from "./replica-store";
import type { OfflineSyncLedger } from "./sync-ledger";

export interface OfflineReplicaCheckpoint {
  readonly generation: string;
  readonly cursor: CollectionCursor;
}

export interface OfflineReplicaView {
  readonly generation: string;
  /** Survives a refresh, but never opt-out or a fresh download. */
  readonly replicaId: string;
  readonly grant: string;
  readonly writesAllowed: boolean;
  readonly snapshot: CollectionSnapshot;
  readonly sync: OfflineSyncLedger;
}

export type OfflineReplicaOwner = Pick<OfflineReplicaView, "generation" | "grant">;

/**
 * The replica a write was planned against. Writes that rebuild their plan from the current
 * replica inside the transaction (ratings, Undo, settings, Sync Hub) pin only its generation.
 */
export type WriteCheckpoint = Pick<OfflineReplicaCheckpoint, "generation"> &
  Partial<OfflineReplicaCheckpoint>;

export function sameCursor(a: CollectionCursor, b: CollectionCursor): boolean {
  return (
    a.collectionId === b.collectionId && a.revision === b.revision && a.syncEpoch === b.syncEpoch
  );
}

/** Rejects a write planned against another replica. */
export function matchesCheckpoint(current: OfflineReplicaView, expected: WriteCheckpoint): boolean {
  return (
    current.generation === expected.generation &&
    (!expected.cursor || sameCursor(current.snapshot.cursor, expected.cursor))
  );
}

/** What the access gates read from the browser; a test passes `memoryReplicaHost()`. */
export interface ReplicaHost {
  readonly database: ReplicaDatabase;
  /** `document.cookie`, read through `readOfflineIdentity` on every access. */
  cookies(): string;
  /** `location.origin`. */
  origin(): string;
  /** Writes need Web Locks to serialize uploads across tabs. */
  canLock(): boolean;
  /** Tells other tabs the replica changed. */
  notifyReplica(): void;
  notifyDownloadedMedia(): void;
}

export interface ReplicaAccess {
  /** The browser's offline identity, read from the host's cookies now. */
  identity(): OfflineBrowserIdentity;
  /** The current grant, unless it is locked or signed out locally. */
  grant(): string | undefined;
  /** The User's slot in any state; null without a User. */
  slot<T>(
    mode: ReplicaMode,
    work: (store: ReplicaStore, active: Replica | undefined) => T,
    userId?: string,
  ): Promise<Awaited<T> | null>;
  /**
   * The current grant's ready replica; null when there is none. In readwrite mode a
   * `QuotaExceededError` reclaims disposable downloaded copies and retries once against the same
   * generation and grant (null if either changed); a second failure rejects. Work may run twice.
   */
  ready<T>(
    mode: ReplicaMode,
    work: (store: ReplicaStore, view: OfflineReplicaView, active: ReadyReplica) => T,
  ): Promise<Awaited<T> | null>;
  /** Media uses the same grant and generation gate without reading the structured snapshot. */
  downloadedMedia<T>(
    owner: OfflineReplicaOwner,
    mode: ReplicaMode,
    work: (store: ReplicaDownloadedMediaStore) => T,
  ): Promise<Awaited<T> | null>;
  notifyChanged(): void;
}

export function createReplicaAccess(host: ReplicaHost): ReplicaAccess {
  const identity = () => readOfflineIdentity(host.cookies());
  function grant() {
    const current = identity();
    return current.locked || current.signedOut ? undefined : current.grant;
  }

  function slot<T>(
    mode: ReplicaMode,
    work: (store: ReplicaStore, active: Replica | undefined) => T,
    userId = identity().userId,
  ): Promise<Awaited<T> | null> {
    if (!userId) return Promise.resolve(null);
    return host.database.transact(mode, (records) => {
      const store = replicaStore(records, userId);
      return new Promise<Awaited<T>>((resolve) => {
        // A throw aborts the transaction and rejects with that error.
        store.getActive((active) => resolve(work(store, active) as Awaited<T>));
      });
    });
  }

  function readyOnce<T>(
    mode: ReplicaMode,
    work: (store: ReplicaStore, view: OfflineReplicaView, active: ReadyReplica) => T,
  ): Promise<Awaited<T> | null> {
    return slot(mode, (store, current) => {
      if (current?.state !== "ready" || current.grant !== grant()) return null;
      return new Promise<Awaited<T> | null>((resolve) => {
        let snapshot: CollectionSnapshot | undefined;
        // Results arrive in request order within the same transaction.
        store.getSnapshot((saved) => {
          snapshot = saved;
        });
        store.getLedger((sync) => {
          if (
            snapshot?.version !== COLLECTION_SNAPSHOT_VERSION ||
            snapshot.instanceOrigin !== host.origin() ||
            snapshot.collection.userId !== current.userId ||
            current.grant !== grant()
          ) {
            resolve(null);
            return;
          }
          const normalizedSnapshot: CollectionSnapshot =
            snapshot.collection.timezoneAutomatic === undefined
              ? {
                  ...snapshot,
                  collection: {
                    ...snapshot.collection,
                    timezoneAutomatic: DEFAULT_TIMEZONE_AUTOMATIC,
                  },
                }
              : snapshot;
          resolve(
            work(
              store,
              {
                generation: current.generation,
                replicaId: current.replicaId ?? current.generation,
                grant: current.grant,
                writesAllowed: current.writesAllowed === true && host.canLock(),
                snapshot: normalizedSnapshot,
                sync,
              },
              current,
            ) as Awaited<T>,
          );
        });
      });
    }) as Promise<Awaited<T> | null>;
  }

  function downloadedMedia<T>(
    owner: OfflineReplicaOwner,
    mode: ReplicaMode,
    work: (store: ReplicaDownloadedMediaStore) => T,
  ): Promise<Awaited<T> | null> {
    return slot(mode, (store, active) => {
      if (
        active?.state !== "ready" ||
        active.generation !== owner.generation ||
        active.grant !== owner.grant ||
        active.grant !== grant()
      )
        return null;
      return work(store.downloadedMedia);
    }) as Promise<Awaited<T> | null>;
  }

  async function ready<T>(
    mode: ReplicaMode,
    work: (store: ReplicaStore, view: OfflineReplicaView, active: ReadyReplica) => T,
  ): Promise<Awaited<T> | null> {
    let owner: OfflineReplicaOwner | undefined;
    try {
      return await readyOnce(mode, (store, view, active) => {
        owner = active;
        return work(store, view, active);
      });
    } catch (error) {
      if (mode !== "readwrite" || !owner || !isStorageQuotaError(error)) throw error;
      // Only disposable downloads can be reclaimed. Retry the original write once, against
      // the same replica, so a storage failure never applies an edit after opt-out or sign-out.
      const reclaimed = await downloadedMedia(owner, "readwrite", (store) =>
        store.read((state) => store.discardCopies(state)),
      );
      if (!reclaimed) throw error;
      host.notifyDownloadedMedia();
      const { generation, grant } = owner;
      return readyOnce(mode, (store, view, active) =>
        active.generation === generation && active.grant === grant
          ? work(store, view, active)
          : null,
      ) as Promise<Awaited<T> | null>;
    }
  }

  return {
    identity,
    grant,
    slot,
    ready,
    downloadedMedia,
    notifyChanged: () => host.notifyReplica(),
  };
}
