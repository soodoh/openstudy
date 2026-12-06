import { COLLECTION_SNAPSHOT_VERSION, type CollectionSnapshot } from "@openstudy/domain";
import { bindExistingSession, matchesOfflineUser, readOfflineGrant } from "./identity";
import { prepareOfflineShell } from "./shell-client";

const databaseName = "openstudy-offline";
const storeName = "collection";
const activeKey = "active";
const snapshotKey = "snapshot";

type Replica = { readonly generation: string; readonly userId: string } & (
  | { readonly state: "seeding" }
  | { readonly state: "ready"; readonly grant: string }
);

function openReplica(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function accessReplica<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore, current: Replica | undefined) => T,
): Promise<Awaited<T>> {
  const db = await openReplica();
  try {
    return await new Promise<Awaited<T>>((resolve, reject) => {
      const transaction = db.transaction(storeName, mode);
      const store = transaction.objectStore(storeName);
      let result: T;
      const request = store.get(activeKey);
      request.onsuccess = () => {
        try {
          result = operation(store, request.result as Replica | undefined);
        } catch (error) {
          transaction.abort();
          reject(error);
        }
      };
      transaction.oncomplete = () => resolve(Promise.resolve(result));
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

function notifyReplicaChanged(): void {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(databaseName);
  channel.postMessage("changed");
  channel.close();
}

export function subscribeToReplicaChanges(onChange: () => void): () => void {
  const channel =
    typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(databaseName);
  channel?.addEventListener("message", onChange);
  // Re-check ownership after authentication in another tab and back/forward restores.
  window.addEventListener("focus", onChange);
  window.addEventListener("pageshow", onChange);
  document.addEventListener("visibilitychange", onChange);
  return () => {
    channel?.close();
    window.removeEventListener("focus", onChange);
    window.removeEventListener("pageshow", onChange);
    document.removeEventListener("visibilitychange", onChange);
  };
}

export function hasOfflineCollection(userId: string): Promise<boolean> {
  return accessReplica(
    "readonly",
    (_store, current) =>
      current?.state === "ready" &&
      current.userId === userId &&
      current.grant === readOfflineGrant(),
  );
}

export async function readOfflineCollection(): Promise<CollectionSnapshot | null> {
  return accessReplica("readonly", (store, current) => {
    if (current?.state !== "ready" || current.grant !== readOfflineGrant()) return null;
    return new Promise<CollectionSnapshot | null>((resolve) => {
      const request = store.get(snapshotKey);
      request.onsuccess = () => {
        const snapshot = request.result as CollectionSnapshot | undefined;
        resolve(
          snapshot?.version === COLLECTION_SNAPSHOT_VERSION &&
            snapshot.instanceOrigin === location.origin &&
            snapshot.collection.userId === current.userId &&
            readOfflineGrant() === current.grant
            ? snapshot
            : null,
        );
      };
    });
  });
}

export async function discardStaleOfflineCollection(activeUserId?: string): Promise<void> {
  const removed = await accessReplica("readwrite", (store, current) => {
    const grant = readOfflineGrant();
    if (activeUserId && !matchesOfflineUser(grant, activeUserId)) return false;
    if (current?.state !== "ready" || current.grant === grant) return false;
    store.clear();
    return true;
  });
  if (removed) notifyReplicaChanged();
}

export async function clearOfflineCollection(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  await accessReplica("readwrite", (store) => store.clear());
  notifyReplicaChanged();
}

export async function seedOfflineCollection(userId: string): Promise<void> {
  const generation = crypto.randomUUID();
  // Reserve the slot before any network work. Opt-out, sign-out, and superseding
  // downloads invalidate late responses from any tab.
  const initialGrant = await accessReplica("readwrite", (store) => {
    const grant = readOfflineGrant();
    if (grant !== undefined && !matchesOfflineUser(grant, userId)) throw new Error("User changed.");
    store.clear();
    store.put({ state: "seeding", generation, userId } satisfies Replica, activeKey);
    return grant;
  });
  notifyReplicaChanged();

  try {
    const [response] = await Promise.all([
      fetch("/api/collection/snapshot", { cache: "no-store", redirect: "error" }),
      prepareOfflineShell(),
    ]);
    if (!response.ok) throw new Error("The Instance could not provide the Collection.");
    const snapshot = (await response.json()) as CollectionSnapshot;
    if (
      snapshot.version !== COLLECTION_SNAPSHOT_VERSION ||
      snapshot.collection.userId !== userId ||
      snapshot.instanceOrigin !== location.origin ||
      snapshot.cursor.collectionId !== snapshot.collection.id ||
      snapshot.cursor.revision !== snapshot.collection.revision
    )
      throw new Error("The snapshot does not match this User and Instance.");

    const committed = await accessReplica("readwrite", (store, current) => {
      if (current?.generation !== generation) return false;
      const grant = bindExistingSession(userId);
      if (!grant || (initialGrant !== undefined && grant !== initialGrant)) return false;
      store.put(snapshot, snapshotKey);
      store.put({ state: "ready", generation, userId, grant } satisfies Replica, activeKey);
      return true;
    });
    if (!committed || !(await hasOfflineCollection(userId)))
      throw new Error("Offline setup was interrupted.");
  } catch (error) {
    await accessReplica("readwrite", (store, current) => {
      if (current?.generation === generation) store.clear();
    });
    throw error;
  } finally {
    notifyReplicaChanged();
  }
}
