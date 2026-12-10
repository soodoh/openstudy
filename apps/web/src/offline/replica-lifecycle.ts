import {
  COLLECTION_SNAPSHOT_VERSION,
  type CollectionPull,
  type CollectionReseed,
  type CollectionSnapshot,
  type DomainCommandReceipt,
  isValidEntityId,
  OFFLINE_NOTE_EDIT_HEADER,
} from "@openstudy/domain";
import { createOperationId } from "../lib/operation-id";
import { type OfflineGrantOwner, offlineGrantUserId } from "./identity";
import { heldMediaAssetIds, requeueCollectedUploads } from "./local-media-assets";
import {
  createReplicaAccess,
  matchesCheckpoint,
  type OfflineReplicaView,
  type ReplicaHost,
  sameCursor,
} from "./replica-access";
import { applyCollectionPull, keptMediaCopies, pullRefreshesBaselines } from "./replica-pull";
import { pullNeedsReviewReceipt } from "./review-undo";
import { OfflineSetupError } from "./setup-error";
import { type PendingChangeProblem, recordVerified, revalidateReseed } from "./sync-ledger";

/** What the replica lifecycle needs beyond the access gates; a test passes `memoryReplicaHost()`. */
export interface ReplicaLifecycleHost extends ReplicaHost {
  /** Runs `change` only while no tab holds an open editor (`withoutOfflineEditors`). */
  withoutEditors<T>(change: () => Promise<T>): Promise<T>;
  /** `GET /api/collection/snapshot` for the session's User; a rejection is a transport failure. */
  downloadSnapshot(): Promise<Response>;
  /** Caches the offline shell; a snapshot is published only after it is ready. */
  prepareShell(): Promise<void>;
}

export type ClearResult = "cleared" | "pending" | "sealed" | "access-changed";
/** What a clear may drop: nothing unverified, everything (a locked grant), or the reviewed changes. */
export type ClearMode =
  | "verified"
  | "locked"
  | { readonly reviewedOperationIds: ReadonlySet<string> };

/**
 * Every operation that reads, replaces or clears the replica as a whole, over one host: the
 * browser binds IndexedDB (`replica.ts`), unit tests bind the in-memory adapter.
 */
export function createReplicaLifecycle(host: ReplicaLifecycleHost) {
  const access = createReplicaAccess(host);
  const accessReplica = access.slot;
  const accessReadyReplica = access.ready;
  const notify = () => host.notifyReplica();

  function isLocalSnapshot(snapshot: CollectionSnapshot, userId: string): boolean {
    return (
      snapshot?.version === COLLECTION_SNAPSHOT_VERSION &&
      snapshot.collection?.userId === userId &&
      snapshot.instanceOrigin === host.origin() &&
      snapshot.cursor?.collectionId === snapshot.collection.id &&
      snapshot.cursor.revision === snapshot.collection.revision &&
      Number.isSafeInteger(snapshot.cursor.revision) &&
      snapshot.cursor.revision >= 0 &&
      isValidEntityId(snapshot.cursor.syncEpoch)
    );
  }

  async function hasLocalGrant(grant: string): Promise<boolean> {
    const userId = offlineGrantUserId(grant);
    if (!userId) return false;
    const found = await accessReplica(
      "readonly",
      (_store, current) =>
        current?.state === "ready" && current.grant === grant && access.identity().grant === grant,
      userId,
    );
    return found === true;
  }

  function readReplica(userId?: string): Promise<OfflineReplicaView | null> {
    return accessReadyReplica("readonly", (_store, replica) =>
      !userId || replica.snapshot.collection.userId === userId ? replica : null,
    );
  }

  async function hasCollection(userId: string): Promise<boolean> {
    return Boolean(await readReplica(userId));
  }

  /** Reads the saved bytes of Media Assets this device still holds for upload. */
  async function readPendingMedia(assetIds: readonly string[]): Promise<ReadonlyMap<string, Blob>> {
    const found = await accessReadyReplica("readonly", (store, { sync }) => {
      const held = heldMediaAssetIds(sync);
      const wanted = assetIds.filter((id) => held.has(id));
      return new Promise<Map<string, Blob>>((resolve) => {
        const blobs = new Map<string, Blob>();
        if (!wanted.length) resolve(blobs);
        let remaining = wanted.length;
        for (const id of wanted) {
          store.pendingMedia.get(id, (blob) => {
            if (blob) blobs.set(id, blob);
            if (--remaining === 0) resolve(blobs);
          });
        }
      });
    });
    return found ?? new Map();
  }

  async function commitPull(
    expected: OfflineReplicaView,
    pull: CollectionPull,
    receipt?: DomainCommandReceipt,
  ): Promise<boolean> {
    const committed = await accessReadyReplica("readwrite", (store, replica) => {
      if (
        !matchesCheckpoint(replica, {
          generation: expected.generation,
          cursor: expected.snapshot.cursor,
        }) ||
        replica.sync.needsReseed
      )
        return "ignored";
      switch (pull.kind) {
        case "reseed-required":
          store.putLedger(replica.sync, { ...replica.sync, needsReseed: true });
          return "reseed-required";
        case "changes":
          break;
        default: {
          const exhaustive: never = pull;
          return exhaustive;
        }
      }
      const { cursor, cards } = pull;
      const { snapshot } = replica;
      if (
        !sameCursor(pull.from, snapshot.cursor) ||
        cursor.collectionId !== snapshot.collection.id ||
        cursor.syncEpoch !== snapshot.cursor.syncEpoch ||
        !Number.isSafeInteger(cursor.revision) ||
        cursor.revision < snapshot.cursor.revision ||
        (receipt && cursor.revision < receipt.resultingRevision)
      )
        return "ignored";
      const advanced = cursor.revision > snapshot.cursor.revision;
      if (advanced && pullNeedsReviewReceipt(replica.sync, cards, receipt?.operationId)) {
        store.putLedger(replica.sync, {
          ...replica.sync,
          needsReseed: true,
          awaitingReviewReceipt: true,
        });
        return "reseed-required";
      }
      const refreshed = advanced || pullRefreshesBaselines(snapshot, pull);
      let next = snapshot;
      if (refreshed) {
        next = applyCollectionPull(snapshot, pull);
        store.putSnapshot(next);
      }
      let result: "applied" | "unchanged" = refreshed ? "applied" : "unchanged";
      const ledger = requeueCollectedUploads(
        next,
        receipt ? recordVerified(replica.sync, receipt) : replica.sync,
        createOperationId,
      );
      if (ledger !== replica.sync) {
        // Bytes stay until the Note changes that reference the file are verified too.
        store.putLedger(replica.sync, ledger);
        result = "applied";
      }
      if (next.mediaAssets === snapshot.mediaAssets) return result;
      return store.downloadedMedia.read((state) => {
        store.downloadedMedia.discardCopies(
          state,
          keptMediaCopies(snapshot.mediaAssets, next.mediaAssets, state.copies.keys()),
        );
        return result;
      });
    });
    if (committed === "applied" || committed === "reseed-required") notify();
    return committed === "applied" || committed === "unchanged";
  }

  /** The new snapshot and revalidated ledger are published together, without clearing the store. */
  async function commitReseed(
    expected: OfflineReplicaView,
    recovery: CollectionReseed,
    writesAllowed: boolean,
    requestedOperations: ReadonlySet<string>,
  ): Promise<boolean> {
    const committed = await accessReadyReplica("readwrite", (store, replica, active) => {
      const { snapshot } = recovery;
      if (
        !replica.sync.needsReseed ||
        !matchesCheckpoint(replica, {
          generation: expected.generation,
          cursor: expected.snapshot.cursor,
        }) ||
        !isLocalSnapshot(snapshot, active.userId) ||
        snapshot.collection.id !== replica.snapshot.collection.id ||
        typeof recovery.sameInstanceHistory !== "boolean" ||
        !Array.isArray(recovery.verified) ||
        !Array.isArray(recovery.replayable)
      )
        return false;
      const ledger = requeueCollectedUploads(
        snapshot,
        revalidateReseed(replica.sync, recovery, requestedOperations),
        createOperationId,
      );
      store.putSnapshot(snapshot);
      store.putLedger(replica.sync, ledger);
      store.putActive({
        ...active,
        generation: crypto.randomUUID(),
        replicaId: replica.replicaId,
        writesAllowed,
      });
      return store.downloadedMedia.read((state) => {
        if (!state.copies.size) return true;
        if (snapshot.cursor.syncEpoch !== replica.snapshot.cursor.syncEpoch) {
          store.downloadedMedia.discardCopies(state);
        } else {
          store.downloadedMedia.discardCopies(
            state,
            keptMediaCopies(
              replica.snapshot.mediaAssets,
              snapshot.mediaAssets,
              state.copies.keys(),
            ),
          );
        }
        return true;
      });
    });
    if (committed) notify();
    return committed === true;
  }

  async function holdChange(
    generation: string,
    operationId: string,
    problem: PendingChangeProblem,
  ): Promise<void> {
    const held = await accessReadyReplica("readwrite", (store, replica) => {
      const { sync } = replica;
      if (
        !matchesCheckpoint(replica, { generation }) ||
        !sync.pending.some(({ edit }) => edit.operationId === operationId)
      )
        return false;
      const pending = sync.pending.map((entry) =>
        entry.edit.operationId === operationId ? { ...entry, problem } : entry,
      );
      store.putLedger(sync, { ...sync, pending });
      return true;
    });
    if (held) notify();
  }

  // Called only with an active session confirmed by the Instance. A new grant for
  // the same User can recover sealed work; a different User never opens this slot.
  async function recover({ grant, userId }: OfflineGrantOwner): Promise<boolean> {
    const recovered = await accessReplica(
      "readwrite",
      (store, current) => {
        if (current?.state !== "ready" || current.grant === grant) return false;
        return new Promise<boolean>((resolve) => {
          store.getLedger((ledger) => {
            if (
              grant !== access.grant() ||
              offlineGrantUserId(grant) !== userId ||
              !ledger.pending.length
            ) {
              resolve(false);
              return;
            }
            // A new generation invalidates requests and editors from the sealed grant.
            store.putActive({ ...current, generation: crypto.randomUUID(), grant });
            resolve(true);
          });
        });
      },
      userId,
    );
    if (recovered) notify();
    return recovered === true;
  }

  /** Clear only the captured User's slot, checking the ledger in the deletion transaction. */
  async function clear(grant: string, mode: ClearMode): Promise<ClearResult> {
    const userId = offlineGrantUserId(grant);
    if (!userId) return "cleared";
    const result = await accessReplica(
      "readwrite",
      (store, current) => {
        function canClear() {
          const identity = access.identity();
          return (
            identity.grant === grant &&
            !identity.signedOut &&
            identity.locked === (mode === "locked")
          );
        }
        if (!canClear()) return "access-changed" satisfies ClearResult;
        if (mode === "locked") {
          store.clear();
          return "cleared" satisfies ClearResult;
        }
        return new Promise<ClearResult>((resolve) => {
          store.getLedger(({ pending }) => {
            if (!canClear()) {
              resolve("access-changed");
              return;
            }
            if (pending.length) {
              if (current?.state !== "ready" || current.grant !== grant) {
                resolve("sealed");
                return;
              }
              if (
                mode === "verified" ||
                pending.some(({ edit }) => !mode.reviewedOperationIds.has(edit.operationId))
              ) {
                resolve("pending");
                return;
              }
            }
            store.clear();
            resolve("cleared");
          });
        });
      },
      userId,
    );
    if (result === "cleared") notify();
    return result ?? "access-changed";
  }

  /** Opt-out: removes the current grant's replica, refusing while a Pending Change is saved. */
  function optOut(): Promise<void> {
    return host.withoutEditors(async () => {
      const removed = await accessReadyReplica("readwrite", (store, { sync }) => {
        if (sync.pending.length) return false;
        store.clear();
        return true;
      });
      if (removed === false) throw new Error("A Pending Change is saved on this device.");
      notify();
    });
  }

  async function downloadSnapshot(userId: string): Promise<{
    readonly snapshot: CollectionSnapshot;
    readonly writesAllowed: boolean;
  }> {
    try {
      const response = await host.downloadSnapshot();
      if (!response.ok) throw new OfflineSetupError("snapshot");
      const snapshot = (await response.json()) as CollectionSnapshot;
      if (!isLocalSnapshot(snapshot, userId)) throw new OfflineSetupError("snapshot");
      return { snapshot, writesAllowed: response.headers.get(OFFLINE_NOTE_EDIT_HEADER) === "1" };
    } catch {
      throw new OfflineSetupError("snapshot");
    }
  }

  async function seedReplica(userId: string): Promise<void> {
    const generation = crypto.randomUUID();
    let reserved = false;
    try {
      // Reserve the slot before any network work. Opt-out, sign-out, and superseding
      // downloads invalidate late responses from any tab.
      const initialGrant = await accessReplica("readwrite", (store) => {
        const grant = access.grant();
        if (!grant || offlineGrantUserId(grant) !== userId) throw new OfflineSetupError("identity");
        return new Promise<string | null>((resolve) => {
          store.getLedger((existing) => {
            if (existing.pending.length || grant !== access.grant()) {
              resolve(null);
              return;
            }
            store.clear();
            store.putActive({ state: "seeding", generation, userId });
            resolve(grant);
          });
        });
      });
      if (!initialGrant) throw new OfflineSetupError("identity");
      reserved = true;
      notify();

      const [{ snapshot, writesAllowed }] = await Promise.all([
        downloadSnapshot(userId),
        host.prepareShell(),
      ]);
      const committed = await accessReplica("readwrite", (store, current) => {
        if (current?.generation !== generation) return false;
        if (access.grant() !== initialGrant) return false;
        store.putSnapshot(snapshot);
        store.putActive({
          state: "ready",
          generation,
          userId,
          grant: initialGrant,
          writesAllowed,
        });
        return true;
      });
      if (!committed || !(await hasCollection(userId))) throw new OfflineSetupError("identity");
    } catch (error) {
      if (reserved) {
        // A failed cleanup must not hide which part of setup failed.
        await accessReplica("readwrite", (store, current) => {
          if (current?.generation === generation) store.clear();
        }).catch(() => {});
      }
      throw error instanceof OfflineSetupError ? error : new OfflineSetupError("storage");
    } finally {
      if (reserved) notify();
    }
  }

  /** Downloads a fresh replica for `userId`, replacing any slot without Pending Changes. */
  function seed(userId: string): Promise<void> {
    return host.withoutEditors(() => seedReplica(userId));
  }

  return {
    access,
    /** Runs a replica replacement only while no tab holds an open editor. */
    withoutEditors: <T>(change: () => Promise<T>) => host.withoutEditors(change),
    hasLocalGrant,
    hasCollection,
    readReplica,
    readPendingMedia,
    commitPull,
    commitReseed,
    holdChange,
    recover,
    clear,
    optOut,
    seed,
  };
}

export type ReplicaLifecycle = ReturnType<typeof createReplicaLifecycle>;
