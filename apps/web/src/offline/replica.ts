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
import { notifyDownloadedMediaChanged } from "./downloaded-media-store";
import { withoutOfflineEditors } from "./editor-lock";
import {
  type OfflineGrantOwner,
  offlineGrantUserId,
  readOfflineGrant,
  readOfflineIdentity,
} from "./identity";
import { heldMediaAssetIds, requeueCollectedUploads } from "./local-media-assets";
import { projectPendingSnapshot } from "./pending-overlay";
import {
  createReplicaAccess,
  matchesCheckpoint,
  type OfflineReplicaView,
  type ReplicaHost,
  sameCursor,
} from "./replica-access";
import { applyCollectionPull, keptMediaCopies, pullRefreshesBaselines } from "./replica-pull";
import { hasReplicaStorage, indexedDbReplicaDatabase, replicaChannel } from "./replica-store";
import { pullNeedsReviewReceipt } from "./review-undo";
import { OfflineSetupError } from "./setup-error";
import { prepareOfflineShell } from "./shell-client";
import { type PendingChangeProblem, recordVerified, revalidateReseed } from "./sync-ledger";

export type {
  OfflineReplicaCheckpoint,
  OfflineReplicaOwner,
  OfflineReplicaView,
} from "./replica-access";

const browserReplicaHost: ReplicaHost = {
  database: indexedDbReplicaDatabase,
  cookies: () => document.cookie,
  origin: () => location.origin,
  canLock: () => Boolean(navigator.locks),
  notifyReplica: () => notifyReplicaChanged(),
  notifyDownloadedMedia: () => notifyDownloadedMediaChanged(),
};

/** The replica gates over the browser; every host member reads the DOM only when called. */
export const replicaAccess = createReplicaAccess(browserReplicaHost);

const accessReplica = replicaAccess.slot;
const accessReadyReplica = replicaAccess.ready;

export function notifyReplicaChanged(): void {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(replicaChannel);
  channel.postMessage("changed");
  channel.close();
}

export function subscribeToReplicaChanges(onChange: (grantChanged: boolean) => void): () => void {
  const channel =
    typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(replicaChannel);
  function accessKey() {
    const { grant, locked, signedOut } = readOfflineIdentity();
    return `${grant}:${locked}:${signedOut}`;
  }
  let lastAccess = accessKey();
  function check() {
    const access = accessKey();
    const changed = access !== lastAccess;
    lastAccess = access;
    onChange(changed);
  }
  channel?.addEventListener("message", check);
  window.cookieStore?.addEventListener("change", checkGrant);
  window.addEventListener("focus", check);
  window.addEventListener("pageshow", check);
  document.addEventListener("visibilitychange", check);
  // Cookie replacement does not reliably emit change events. Cover auth requests
  // made outside the app and tabs that remain visible without a focus event.
  function checkGrant() {
    if (accessKey() !== lastAccess) check();
  }
  const timer = window.setInterval(checkGrant, 500);
  return () => {
    window.clearInterval(timer);
    channel?.close();
    window.cookieStore?.removeEventListener("change", checkGrant);
    window.removeEventListener("focus", check);
    window.removeEventListener("pageshow", check);
    document.removeEventListener("visibilitychange", check);
  };
}

export async function hasLocalGrant(grant: string): Promise<boolean> {
  const userId = offlineGrantUserId(grant);
  if (!userId) return false;
  const found = await accessReplica(
    "readonly",
    (_store, current) =>
      current?.state === "ready" &&
      current.grant === grant &&
      readOfflineIdentity().grant === grant,
    userId,
  );
  return found === true;
}

export async function hasOfflineCollection(userId: string): Promise<boolean> {
  return Boolean(await readOfflineReplica(userId));
}

/** Media uses the same grant and generation gate without reading the structured snapshot per file. */
export const accessOfflineDownloadedMedia = replicaAccess.downloadedMedia;

export function readOfflineReplica(userId?: string): Promise<OfflineReplicaView | null> {
  return accessReadyReplica("readonly", (_store, replica) =>
    !userId || replica.snapshot.collection.userId === userId ? replica : null,
  );
}

/** Reads the saved bytes of Media Assets this device still holds for upload. */
export async function readOfflinePendingMedia(
  assetIds: readonly string[],
): Promise<ReadonlyMap<string, Blob>> {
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

export function displayOfflineSnapshot({ snapshot, sync }: OfflineReplicaView): CollectionSnapshot {
  return projectPendingSnapshot(snapshot, sync);
}

export async function commitOfflinePull(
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
  if (committed === "applied" || committed === "reseed-required") notifyReplicaChanged();
  return committed === "applied" || committed === "unchanged";
}

/** The new snapshot and revalidated ledger are published together, without clearing the store. */
export async function commitOfflineReseed(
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
          keptMediaCopies(replica.snapshot.mediaAssets, snapshot.mediaAssets, state.copies.keys()),
        );
      }
      return true;
    });
  });
  if (committed) notifyReplicaChanged();
  return committed === true;
}

export async function holdOfflineChange(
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
  if (held) notifyReplicaChanged();
}

// Called only with an active session confirmed by the Instance. A new grant for
// the same User can recover sealed work; a different User never opens this slot.
export async function recoverOfflineCollection({
  grant,
  userId,
}: OfflineGrantOwner): Promise<boolean> {
  const recovered = await accessReplica(
    "readwrite",
    (store, current) => {
      if (current?.state !== "ready" || current.grant === grant) return false;
      return new Promise<boolean>((resolve) => {
        store.getLedger((ledger) => {
          if (
            grant !== readOfflineGrant() ||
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
  if (recovered) notifyReplicaChanged();
  return recovered === true;
}

type ClearResult = "cleared" | "pending" | "sealed" | "access-changed";

/** Clear only the captured User's slot, checking the ledger in the deletion transaction. */
export async function clearOfflineCollection(
  grant: string,
  mode: "verified" | "locked" | { readonly reviewedOperationIds: ReadonlySet<string> },
): Promise<ClearResult> {
  const userId = offlineGrantUserId(grant);
  if (!userId || !hasReplicaStorage()) return "cleared";
  const result = await accessReplica(
    "readwrite",
    (store, current) => {
      function canClear() {
        const identity = readOfflineIdentity();
        return (
          identity.grant === grant && !identity.signedOut && identity.locked === (mode === "locked")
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
  if (result === "cleared") notifyReplicaChanged();
  return result ?? "access-changed";
}

export function removeOfflineCollection(): Promise<void> {
  return withoutOfflineEditors(async () => {
    const removed = await accessReadyReplica("readwrite", (store, { sync }) => {
      if (sync.pending.length) return false;
      store.clear();
      return true;
    });
    if (removed === false) throw new Error("A Pending Change is saved on this device.");
    notifyReplicaChanged();
  });
}

function isLocalSnapshot(snapshot: CollectionSnapshot, userId: string): boolean {
  return (
    snapshot?.version === COLLECTION_SNAPSHOT_VERSION &&
    snapshot.collection?.userId === userId &&
    snapshot.instanceOrigin === location.origin &&
    snapshot.cursor?.collectionId === snapshot.collection.id &&
    snapshot.cursor.revision === snapshot.collection.revision &&
    Number.isSafeInteger(snapshot.cursor.revision) &&
    snapshot.cursor.revision >= 0 &&
    isValidEntityId(snapshot.cursor.syncEpoch)
  );
}

async function downloadSnapshot(userId: string): Promise<{
  readonly snapshot: CollectionSnapshot;
  readonly writesAllowed: boolean;
}> {
  try {
    const response = await fetch("/api/collection/snapshot", {
      cache: "no-store",
      redirect: "error",
    });
    if (!response.ok) throw new OfflineSetupError("snapshot");
    const snapshot = (await response.json()) as CollectionSnapshot;
    if (!isLocalSnapshot(snapshot, userId)) throw new OfflineSetupError("snapshot");
    return { snapshot, writesAllowed: response.headers.get(OFFLINE_NOTE_EDIT_HEADER) === "1" };
  } catch {
    throw new OfflineSetupError("snapshot");
  }
}

export function seedOfflineCollection(userId: string): Promise<void> {
  return withoutOfflineEditors(() => seedReplica(userId));
}

async function seedReplica(userId: string): Promise<void> {
  const generation = crypto.randomUUID();
  let reserved = false;
  try {
    // Reserve the slot before any network work. Opt-out, sign-out, and superseding
    // downloads invalidate late responses from any tab.
    const initialGrant = await accessReplica("readwrite", (store) => {
      const grant = readOfflineGrant();
      if (!grant || offlineGrantUserId(grant) !== userId) throw new OfflineSetupError("identity");
      return new Promise<string | null>((resolve) => {
        store.getLedger((existing) => {
          if (existing.pending.length || grant !== readOfflineGrant()) {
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
    notifyReplicaChanged();

    const [{ snapshot, writesAllowed }] = await Promise.all([
      downloadSnapshot(userId),
      prepareOfflineShell(),
    ]);
    const committed = await accessReplica("readwrite", (store, current) => {
      if (current?.generation !== generation) return false;
      if (readOfflineGrant() !== initialGrant) return false;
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
    if (!committed || !(await hasOfflineCollection(userId)))
      throw new OfflineSetupError("identity");
  } catch (error) {
    if (reserved) {
      // A failed cleanup must not hide which part of setup failed.
      await accessReplica("readwrite", (store, current) => {
        if (current?.generation === generation) store.clear();
      }).catch(() => {});
    }
    throw error instanceof OfflineSetupError ? error : new OfflineSetupError("storage");
  } finally {
    if (reserved) notifyReplicaChanged();
  }
}
