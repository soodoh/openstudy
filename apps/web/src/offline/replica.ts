import {
  COLLECTION_SNAPSHOT_VERSION,
  type CollectionCursor,
  type CollectionPull,
  type CollectionSnapshot,
  type DomainCommandReceipt,
  isOfflineEditableField,
  isValidNoteFieldEditPayload,
  OFFLINE_NOTE_EDIT_HEADER,
  OFFLINE_NOTE_EDIT_VERSION,
  type PendingNoteEdit,
  type ReplicaRows,
} from "@openstudy/domain";
import { createOperationId } from "../lib/operation-id";
import { offlineGrantUserId, readOfflineGrant } from "./identity";
import { OfflineSetupError } from "./setup-error";
import { prepareOfflineShell } from "./shell-client";

const databaseName = "openstudy-offline";
const storeName = "collection";
const activeKey = "active";
const snapshotKey = "snapshot";
const syncKey = "pending-note-edit";
const localFieldKey = "local-note-field";

type LocalNoteField = PendingNoteEdit["command"]["payload"];

interface OfflineSyncLedger {
  readonly pending?: { readonly edit: PendingNoteEdit; readonly held?: string };
  readonly verified?: DomainCommandReceipt;
  readonly needsReseed?: boolean;
}

export interface OfflineReplicaCheckpoint {
  readonly generation: string;
  readonly cursor: CollectionCursor;
}

export interface OfflineReplicaView {
  readonly generation: string;
  readonly writesAllowed: boolean;
  readonly snapshot: CollectionSnapshot;
  readonly sync: OfflineSyncLedger;
  readonly localField?: LocalNoteField;
}

type Replica = { readonly generation: string; readonly userId: string } & (
  | { readonly state: "seeding" }
  | { readonly state: "ready"; readonly grant: string; readonly writesAllowed?: boolean }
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
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("Offline transaction aborted."));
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

export function subscribeToReplicaChanges(onChange: (grantChanged: boolean) => void): () => void {
  const channel =
    typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(databaseName);
  let lastGrant = readOfflineGrant();
  function check() {
    const grant = readOfflineGrant();
    const changed = grant !== lastGrant;
    lastGrant = grant;
    onChange(changed);
  }
  channel?.addEventListener("message", check);
  window.addEventListener("focus", check);
  window.addEventListener("pageshow", check);
  document.addEventListener("visibilitychange", check);
  // Cookie replacement does not reliably emit change events. Cover auth requests
  // made outside the app and tabs that remain visible without a focus event.
  const timer = window.setInterval(() => {
    if (readOfflineGrant() !== lastGrant) check();
  }, 500);
  return () => {
    window.clearInterval(timer);
    channel?.close();
    window.removeEventListener("focus", check);
    window.removeEventListener("pageshow", check);
    document.removeEventListener("visibilitychange", check);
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

function accessReadyReplica<T>(
  mode: IDBTransactionMode,
  operate: (store: IDBObjectStore, replica: OfflineReplicaView) => T,
): Promise<T | null> {
  return accessReplica(mode, (store, current) => {
    if (current?.state !== "ready" || current.grant !== readOfflineGrant()) return null;
    return new Promise<T | null>((resolve) => {
      // IndexedDB delivers these results in request order within the same transaction.
      const snapshotRequest = store.get(snapshotKey);
      const syncRequest = store.get(syncKey);
      const fieldRequest = store.get(localFieldKey);
      fieldRequest.onsuccess = () => {
        const snapshot = snapshotRequest.result as CollectionSnapshot | undefined;
        if (
          snapshot?.version !== COLLECTION_SNAPSHOT_VERSION ||
          snapshot.instanceOrigin !== location.origin ||
          snapshot.collection.userId !== current.userId ||
          current.grant !== readOfflineGrant()
        ) {
          resolve(null);
          return;
        }
        try {
          resolve(
            operate(store, {
              generation: current.generation,
              writesAllowed: current.writesAllowed === true,
              snapshot,
              sync: (syncRequest.result as OfflineSyncLedger | undefined) ?? {},
              localField: fieldRequest.result as LocalNoteField | undefined,
            }),
          );
        } catch {
          store.transaction.abort();
          resolve(null);
        }
      };
    });
  });
}

export function readOfflineReplica(userId?: string): Promise<OfflineReplicaView | null> {
  return accessReadyReplica("readonly", (_store, replica) =>
    !userId || replica.snapshot.collection.userId === userId ? replica : null,
  );
}

export function displayOfflineSnapshot({
  snapshot,
  localField,
}: OfflineReplicaView): CollectionSnapshot {
  if (!localField) return snapshot;
  const { id, fieldName, value } = localField;
  return {
    ...snapshot,
    notes: snapshot.notes.map((note) =>
      note.id === id ? { ...note, fields: { ...note.fields, [fieldName]: value } } : note,
    ),
  };
}

function sameCursor(a: CollectionCursor, b: CollectionCursor) {
  return (
    a.collectionId === b.collectionId && a.revision === b.revision && a.syncEpoch === b.syncEpoch
  );
}

function matchesCheckpoint(current: OfflineReplicaView, expected: OfflineReplicaCheckpoint) {
  return (
    current.generation === expected.generation &&
    sameCursor(current.snapshot.cursor, expected.cursor)
  );
}

export async function saveOfflineNoteField(
  expected: OfflineReplicaCheckpoint,
  field: LocalNoteField,
): Promise<"saved" | "stale"> {
  const saved = await accessReadyReplica("readwrite", (store, replica) => {
    if (!matchesCheckpoint(replica, expected)) return "stale";
    if (
      !replica.writesAllowed ||
      replica.sync.pending ||
      replica.sync.needsReseed ||
      !isValidNoteFieldEditPayload(field)
    )
      return false;
    const { snapshot } = replica;
    const { collectionId, revision: baseRevision, syncEpoch } = snapshot.cursor;
    if (!syncEpoch) return false;
    const note = snapshot.notes.find(({ id, trashedAt }) => id === field.id && trashedAt === null);
    const definition = snapshot.noteTypes
      .find(({ id }) => id === note?.noteTypeId)
      ?.fields.find(({ name }) => name === field.fieldName);
    const operationId = createOperationId();
    if (
      !operationId ||
      !note ||
      !definition ||
      !isOfflineEditableField(definition.kind) ||
      !Object.hasOwn(note.fields, field.fieldName)
    )
      return false;
    const edit: PendingNoteEdit = {
      version: OFFLINE_NOTE_EDIT_VERSION,
      operationId,
      collectionId,
      baseRevision,
      syncEpoch,
      dependsOn: [],
      command: { type: "note.edit_field", payload: field },
    };
    store.put(field, localFieldKey);
    store.put({ ...replica.sync, pending: { edit } } satisfies OfflineSyncLedger, syncKey);
    return true;
  });
  if (saved === "stale") return saved;
  if (!saved) throw new Error("Offline Note edit was not saved.");
  notifyReplicaChanged();
  return "saved";
}

function applyRows<T extends { readonly id: string }>(
  rows: readonly T[],
  changes: ReplicaRows<T>,
): readonly T[] {
  if (!changes.upserts.length && !changes.deletedIds.length) return rows;
  const next = new Map(rows.map((row) => [row.id, row]));
  for (const id of changes.deletedIds) next.delete(id);
  for (const row of changes.upserts) next.set(row.id, row);
  return [...next.values()];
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
        store.put({ ...replica.sync, needsReseed: true } satisfies OfflineSyncLedger, syncKey);
        return "reseed-required";
      case "changes":
        break;
      default: {
        const exhaustive: never = pull;
        return exhaustive;
      }
    }
    const { cursor, notes, cards, tags, updatedAt } = pull;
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
    if (advanced) {
      store.put(
        {
          ...snapshot,
          cursor,
          collection: { ...snapshot.collection, revision: cursor.revision, updatedAt },
          notes: applyRows(snapshot.notes, notes),
          cards: applyRows(snapshot.cards, cards),
          tags: applyRows(snapshot.tags, tags),
        } satisfies CollectionSnapshot,
        snapshotKey,
      );
    }
    if (receipt && replica.sync.pending?.edit?.operationId === receipt.operationId) {
      store.delete(localFieldKey);
      store.put({ verified: receipt } satisfies OfflineSyncLedger, syncKey);
      return "applied";
    }
    return advanced ? "applied" : "unchanged";
  });
  if (committed === "applied" || committed === "reseed-required") notifyReplicaChanged();
  return committed === "applied" || committed === "unchanged";
}

export async function holdOfflineEdit(expected: OfflineReplicaView, reason: string): Promise<void> {
  const held = await accessReadyReplica("readwrite", (store, replica) => {
    const { pending } = replica.sync;
    if (
      !pending ||
      replica.generation !== expected.generation ||
      pending.edit?.operationId !== expected.sync.pending?.edit?.operationId
    )
      return false;
    store.put(
      { ...replica.sync, pending: { ...pending, held: reason } } satisfies OfflineSyncLedger,
      syncKey,
    );
    return true;
  });
  if (held) notifyReplicaChanged();
}

export async function discardStaleOfflineCollection(activeUserId?: string): Promise<void> {
  const removed = await accessReplica("readwrite", (store, current) => {
    const grant = readOfflineGrant();
    if (activeUserId && offlineGrantUserId(grant) !== activeUserId) return false;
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

export async function removeOfflineCollection(): Promise<void> {
  const removed = await accessReadyReplica("readwrite", (store, { sync }) => {
    if (sync.pending) return false;
    store.clear();
    return true;
  });
  if (removed === false) throw new Error("A Pending Change is saved on this device.");
  notifyReplicaChanged();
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
    if (
      snapshot.version !== COLLECTION_SNAPSHOT_VERSION ||
      snapshot.collection.userId !== userId ||
      snapshot.instanceOrigin !== location.origin ||
      snapshot.cursor.collectionId !== snapshot.collection.id ||
      snapshot.cursor.revision !== snapshot.collection.revision
    )
      throw new OfflineSetupError("snapshot");
    return { snapshot, writesAllowed: response.headers.get(OFFLINE_NOTE_EDIT_HEADER) === "1" };
  } catch {
    throw new OfflineSetupError("snapshot");
  }
}

export async function seedOfflineCollection(userId: string): Promise<void> {
  const generation = crypto.randomUUID();
  let reserved = false;
  try {
    // Reserve the slot before any network work. Opt-out, sign-out, and superseding
    // downloads invalidate late responses from any tab.
    const initialGrant = await accessReplica("readwrite", (store) => {
      const grant = readOfflineGrant();
      if (!grant || offlineGrantUserId(grant) !== userId) throw new OfflineSetupError("identity");
      return new Promise<string | null>((resolve) => {
        const existing = store.get(syncKey);
        existing.onsuccess = () => {
          if (
            (existing.result as OfflineSyncLedger | undefined)?.pending ||
            grant !== readOfflineGrant()
          ) {
            resolve(null);
            return;
          }
          store.clear();
          store.put({ state: "seeding", generation, userId } satisfies Replica, activeKey);
          resolve(grant);
        };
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
      store.put(snapshot, snapshotKey);
      store.put(
        {
          state: "ready",
          generation,
          userId,
          grant: initialGrant,
          writesAllowed,
        } satisfies Replica,
        activeKey,
      );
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
