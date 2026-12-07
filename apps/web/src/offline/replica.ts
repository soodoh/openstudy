import {
  COLLECTION_SNAPSHOT_VERSION,
  type CollectionCursor,
  type CollectionPull,
  type CollectionReseed,
  type CollectionSnapshot,
  canonicalizeTagKey,
  type DomainCommandReceipt,
  isSupportedPendingChange,
  isSupportedPendingNoteChange,
  isValidEntityId,
  isValidOfflineNoteAuthoring,
  isValidOfflineNoteChangePayload,
  MAX_PENDING_CHANGES,
  OFFLINE_DECK_CHANGE_VERSION,
  OFFLINE_NOTE_AUTHOR_VERSION,
  OFFLINE_NOTE_CHANGE_VERSION,
  OFFLINE_NOTE_EDIT_HEADER,
  OFFLINE_RATING_VERSION,
  OFFLINE_REVIEW_UNDO_VERSION,
  OFFLINE_STUDY_SETTINGS_VERSION,
  OFFLINE_TRASH_VERSION,
  type OfflineDeckChange,
  type OfflineNoteChange,
  type OfflineStudySettingsChange,
  type OfflineTrashChange,
  type PendingDeckChange,
  type PendingNoteAuthoring,
  type PendingNoteChange,
  type PendingStudySettingsChange,
} from "@openstudy/domain";
import {
  buildScheduleContextForCard,
  offlineCardPrecondition,
  offlineStudyRules,
  planOfflineRating,
} from "@openstudy/scheduler";
import { createOperationId } from "../lib/operation-id";
import {
  deckCreationDependencies,
  type OfflineDeckInput,
  type OfflineDeckPlan,
  planOfflineDeckChange,
  resolvedDeckChange,
} from "./deck-hierarchy";
import {
  isStorageQuotaError,
  notifyDownloadedMediaChanged,
  type ReplicaDownloadedMediaStore,
  replicaDownloadedMediaStore,
} from "./downloaded-media-store";
import { withoutOfflineEditors } from "./editor-lock";
import {
  type OfflineGrantOwner,
  offlineGrantUserId,
  readOfflineGrant,
  readOfflineIdentity,
} from "./identity";
import {
  heldMediaAssetIds,
  type LocalMediaAsset,
  noteMediaAssetIds,
  planMediaUploads,
  requeueCollectedUploads,
} from "./local-media-assets";
import {
  type OfflineAuthorInput,
  type OfflineConversionInput,
  prepareOfflineNoteAuthoring,
  prepareOfflineNoteConversion,
} from "./note-authoring";
import { applyOfflineTrashChange, trashChangeDependencies } from "./offline-trash";
import { ratingDependencies } from "./rating-dependencies";
import { applyCollectionPull, keptMediaCopies, pullRefreshesBaselines } from "./replica-pull";
import {
  affectsLeechTag,
  canQueueReviewUndo,
  latestOfflineReview,
  pullNeedsReviewReceipt,
} from "./review-undo";
import { OfflineSetupError } from "./setup-error";
import { prepareOfflineShell } from "./shell-client";
import {
  type OfflineStudySettingsIntent,
  planOfflineStudySettings,
  rebaseStudySettingsChange,
} from "./study-settings";
import {
  type OfflineRatingInput,
  ratingContext,
  readOfflineStudy,
  studyCardCheckpoint,
} from "./study-state";
import {
  dependencyReceipts,
  editableNoteField,
  noteChangeDependencies,
  type OfflinePendingChange,
  type OfflineSyncLedger,
  type PendingChangeProblem,
  projectableChanges,
  projectPendingReplica,
  projectPendingSnapshot,
  readSyncLedger,
  recordVerified,
  revalidateReseed,
} from "./sync-ledger";

const databaseName = "openstudy-offline";
const storeName = "collection";
const activeKey = "active";
const snapshotKey = "snapshot";
const syncKey = "pending-note-edit";
const replicaKeys = [activeKey, snapshotKey, syncKey] as const;
type ReplicaKey = (typeof replicaKeys)[number];

/**
 * Bytes of Media Assets attached offline, keyed by asset ID. They live outside the downloaded
 * media range, so reclaiming disposable copies never touches them.
 */
function pendingMediaStore(store: IDBObjectStore, userId: string) {
  const prefix = [userId, "pending-media"];
  return {
    put: (assetId: string, blob: Blob) => store.put(blob, [...prefix, assetId]),
    get: (assetId: string) => store.get([...prefix, assetId]),
    delete: (assetId: string) => store.delete([...prefix, assetId]),
    clear: () => store.delete(IDBKeyRange.bound(prefix, [...prefix, []], true, true)),
  };
}

function replicaStore(store: IDBObjectStore, userId: string) {
  const downloadedMedia = replicaDownloadedMediaStore(store, userId);
  const pendingMedia = pendingMediaStore(store, userId);
  return {
    downloadedMedia,
    pendingMedia,
    transaction: store.transaction,
    get: (key: ReplicaKey) => store.get([userId, key]),
    put: (value: unknown, key: ReplicaKey) => store.put(value, [userId, key]),
    /**
     * Publishes a ledger and drops the bytes of uploads that left the queue once no pending
     * change still depends on them.
     */
    putLedger(previous: OfflineSyncLedger, next: OfflineSyncLedger) {
      const kept = heldMediaAssetIds(next);
      for (const assetId of heldMediaAssetIds(previous)) {
        if (!kept.has(assetId)) pendingMedia.delete(assetId);
      }
      store.put(next, [userId, syncKey]);
    },
    clear: () => {
      for (const key of replicaKeys) store.delete([userId, key]);
      downloadedMedia.clear();
      pendingMedia.clear();
    },
  };
}
type ReplicaStore = ReturnType<typeof replicaStore>;

export interface OfflineReplicaCheckpoint {
  readonly generation: string;
  readonly cursor: CollectionCursor;
}

export interface OfflineNoteEditorCheckpoint extends OfflineReplicaCheckpoint {
  readonly notePendingKeys?: ReturnType<typeof noteEditorPendingKeys>;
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

type Replica = { readonly generation: string; readonly userId: string } & (
  | { readonly state: "seeding" }
  | {
      readonly state: "ready";
      readonly grant: string;
      readonly writesAllowed?: boolean;
      readonly replicaId?: string;
    }
);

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

async function accessReplica<T>(
  mode: IDBTransactionMode,
  operation: (store: ReplicaStore, current: Replica | undefined) => T,
  userId = readOfflineIdentity().userId,
): Promise<Awaited<T> | null> {
  if (!userId) return null;
  const db = await openReplica();
  try {
    return await new Promise<Awaited<T>>((resolve, reject) => {
      const transaction = db.transaction(storeName, mode);
      const store = replicaStore(transaction.objectStore(storeName), userId);
      let result: Promise<Awaited<T>>;
      const request = store.get(activeKey);
      request.onsuccess = () => {
        try {
          result = Promise.resolve(operation(store, request.result as Replica | undefined));
          void result.catch(reject);
        } catch (error) {
          transaction.abort();
          reject(error);
        }
      };
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("Offline transaction aborted."));
    });
  } finally {
    db.close();
  }
}

export function notifyReplicaChanged(): void {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(databaseName);
  channel.postMessage("changed");
  channel.close();
}

export function subscribeToReplicaChanges(onChange: (grantChanged: boolean) => void): () => void {
  const channel =
    typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(databaseName);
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

type ReadyReplicaOperation<T> = (
  store: ReplicaStore,
  replica: OfflineReplicaView,
  active: Extract<Replica, { state: "ready" }>,
) => T;

async function accessReadyReplica<T>(
  mode: IDBTransactionMode,
  operate: ReadyReplicaOperation<T>,
): Promise<T | null> {
  let owner: OfflineReplicaOwner | undefined;
  try {
    return await accessReadyReplicaOnce(mode, (store, replica, active) => {
      owner = active;
      return operate(store, replica, active);
    });
  } catch (error) {
    if (mode !== "readwrite" || !owner || !isStorageQuotaError(error)) throw error;
    // Only disposable downloads can be reclaimed. Retry the original write once, against
    // the same replica, so a storage failure never applies an edit after opt-out or sign-out.
    const reclaimed = await accessOfflineDownloadedMedia(owner, "readwrite", (store) =>
      store.read((state) => store.discardCopies(state)),
    );
    if (!reclaimed) throw error;
    notifyDownloadedMediaChanged();
    const { generation, grant } = owner;
    return accessReadyReplicaOnce(mode, (store, replica, active) =>
      active.generation === generation && active.grant === grant
        ? operate(store, replica, active)
        : null,
    );
  }
}

async function accessReadyReplicaOnce<T>(
  mode: IDBTransactionMode,
  operate: ReadyReplicaOperation<T>,
): Promise<T | null> {
  let operationError: unknown;
  return accessReplica(mode, (store, current) => {
    if (current?.state !== "ready" || current.grant !== readOfflineGrant()) return null;
    return new Promise<T | null>((resolve) => {
      // IndexedDB delivers these results in request order within the same transaction.
      const snapshotRequest = store.get(snapshotKey);
      const syncRequest = store.get(syncKey);
      syncRequest.onsuccess = () => {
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
            operate(
              store,
              {
                generation: current.generation,
                replicaId: current.replicaId ?? current.generation,
                grant: current.grant,
                writesAllowed: current.writesAllowed === true && Boolean(navigator.locks),
                snapshot,
                sync: readSyncLedger(syncRequest.result),
              },
              current,
            ),
          );
        } catch (error) {
          operationError = error;
          store.transaction.abort();
          resolve(null);
        }
      };
    });
  }).catch((error) => {
    throw operationError ?? error;
  });
}

export type OfflineReplicaOwner = Pick<OfflineReplicaView, "generation" | "grant">;

/** Media uses the same grant and generation gate without reading the structured snapshot per file. */
export function accessOfflineDownloadedMedia<T>(
  owner: OfflineReplicaOwner,
  mode: IDBTransactionMode,
  operate: (store: ReplicaDownloadedMediaStore) => T,
): Promise<Awaited<T> | null> {
  return accessReplica(mode, (store, active) => {
    if (
      active?.state !== "ready" ||
      active.generation !== owner.generation ||
      active.grant !== owner.grant ||
      active.grant !== readOfflineGrant()
    )
      return null;
    return operate(store.downloadedMedia);
  });
}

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
        const request = store.pendingMedia.get(id);
        request.onsuccess = () => {
          if (request.result instanceof Blob) blobs.set(id, request.result);
          if (--remaining === 0) resolve(blobs);
        };
      }
    });
  });
  return found ?? new Map();
}

export function displayOfflineSnapshot({ snapshot, sync }: OfflineReplicaView): CollectionSnapshot {
  return projectPendingSnapshot(snapshot, sync);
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

function makePendingNoteChange(
  { collectionId, revision: baseRevision, syncEpoch }: CollectionCursor,
  id: string,
  change: OfflineNoteChange,
  resolution: boolean,
): PendingNoteChange | null {
  const operationId = createOperationId();
  const payload = { id, change, resolution, dependsOn: [] };
  if (!syncEpoch || !operationId || !isValidOfflineNoteChangePayload(payload)) return null;
  return {
    version: OFFLINE_NOTE_CHANGE_VERSION,
    operationId,
    collectionId,
    baseRevision,
    syncEpoch,
    command: { type: "note.offline_change", payload },
  };
}

export async function saveOfflineNoteChange(
  expected: OfflineReplicaCheckpoint,
  noteId: string,
  change: OfflineNoteChange,
): Promise<"saved" | "stale"> {
  const saved = await accessReadyReplica("readwrite", (store, replica) => {
    if (!matchesCheckpoint(replica, expected)) return "stale";
    const { snapshot, sync, writesAllowed } = replica;
    if (!writesAllowed || sync.needsReseed || sync.pending.length >= MAX_PENDING_CHANGES)
      return false;
    const note = displayOfflineSnapshot(replica).notes.find(({ id }) => id === noteId);
    if (!note || note.trashedAt !== null) return "stale";
    const overlay = projectableChanges(sync);
    if (
      change.kind === "field" &&
      editableNoteField(snapshot, note, change.fieldName) !== change.before
    )
      return "stale";
    if (change.kind === "tags") {
      const current = new Set(note.tags.map(canonicalizeTagKey));
      if (
        change.remove.some((tag) => !current.has(canonicalizeTagKey(tag))) ||
        change.add.some((tag) => current.has(canonicalizeTagKey(tag)))
      )
        return "stale";
    }
    const edit = makePendingNoteChange(snapshot.cursor, noteId, change, false);
    if (!edit) return false;
    const pending = [
      ...sync.pending,
      {
        id: edit.operationId,
        edit,
        requires: noteChangeDependencies(overlay, noteId, change),
        releasesDependents: true,
        authoredAt: Date.now(),
      },
    ];
    // The durable command is also the local overlay, so they cannot be committed separately.
    store.put({ ...sync, pending } satisfies OfflineSyncLedger, syncKey);
    return true;
  });
  if (saved === "stale") return saved;
  if (!saved) throw new Error("Offline Note change was not saved.");
  notifyReplicaChanged();
  return "saved";
}

function makePendingStudySettings(
  { collectionId, revision: baseRevision, syncEpoch }: CollectionCursor,
  change: OfflineStudySettingsChange,
): PendingStudySettingsChange | null {
  const operationId = createOperationId();
  if (!syncEpoch || !operationId) return null;
  const edit = {
    version: OFFLINE_STUDY_SETTINGS_VERSION,
    operationId,
    collectionId,
    baseRevision,
    syncEpoch,
    command: { type: "study_settings.offline_change", payload: { change, dependsOn: [] } },
  } as const;
  return isSupportedPendingChange(edit) ? edit : null;
}

/** Saves a Deck Preset or study-settings change; the record is also its local overlay. */
export async function saveOfflineStudySettings(
  generation: string,
  intent: OfflineStudySettingsIntent,
): Promise<{ readonly presetId?: string }> {
  const saved = await accessReadyReplica("readwrite", (store, replica) => {
    const { snapshot, sync, writesAllowed } = replica;
    if (
      generation !== replica.generation ||
      !writesAllowed ||
      sync.needsReseed ||
      sync.pending.length >= MAX_PENDING_CHANGES
    )
      return null;
    const projected = projectableChanges(sync);
    const shown = new Set(projected.map(({ id }) => id));
    const planned = planOfflineStudySettings(
      displayOfflineSnapshot(replica),
      { ...sync, pending: projected },
      intent,
      () => createOperationId() ?? "",
      sync.pending.filter(({ id }) => !shown.has(id)),
    );
    if (!planned) return {};
    const edit = makePendingStudySettings(snapshot.cursor, planned.change);
    if (!edit) return null;
    const entry: OfflinePendingChange = {
      id: edit.operationId,
      edit,
      requires: planned.requires,
      releasesDependents: true,
      authoredAt: Date.now(),
    };
    store.put({ ...sync, pending: [...sync.pending, entry] } satisfies OfflineSyncLedger, syncKey);
    return planned.change.kind === "deck_preset_create"
      ? { presetId: planned.change.presetId }
      : {};
  });
  if (!saved) throw new Error("These settings were not saved on this device.");
  notifyReplicaChanged();
  return saved;
}

/**
 * Saves related Trash changes (for example a multi-item restore) in one IndexedDB commit, in
 * order. Each one depends on earlier local changes to the rows it affects.
 */
export async function saveOfflineTrashChanges(
  expected: OfflineReplicaCheckpoint,
  changes: readonly OfflineTrashChange[],
): Promise<"saved" | "stale"> {
  const saved = await accessReadyReplica("readwrite", (store, replica) => {
    if (!matchesCheckpoint(replica, expected)) return "stale";
    const { snapshot, sync, writesAllowed } = replica;
    const { collectionId, revision: baseRevision, syncEpoch } = snapshot.cursor;
    if (
      !writesAllowed ||
      !syncEpoch ||
      sync.needsReseed ||
      !changes.length ||
      sync.pending.length + changes.length > MAX_PENDING_CHANGES
    )
      return false;
    let ledger: OfflineSyncLedger = sync;
    const authoredAt = Date.now();
    for (const change of changes) {
      const local = projectPendingReplica(snapshot, ledger).snapshot;
      const rows = {
        notes: new Map(local.notes.map((note) => [note.id, note])),
        cards: new Map(local.cards.map((card) => [card.id, card])),
        decks: new Map(local.decks.map((deck) => [deck.id, deck])),
      };
      const impact = applyOfflineTrashChange(rows, change, authoredAt);
      // The local view no longer matches what the User chose, or the change would do nothing.
      if (!impact || !(impact.deckIds.length || impact.noteIds.length || impact.cardIds.length))
        return "stale";
      const requires = trashChangeDependencies(projectableChanges(ledger), impact);
      const clean = new Set(projectableChanges(ledger, true).map(({ id }) => id));
      if (requires.some((id) => !clean.has(id))) return "stale";
      const operationId = createOperationId();
      const edit = {
        version: OFFLINE_TRASH_VERSION,
        operationId,
        collectionId,
        baseRevision,
        syncEpoch,
        command: { type: "trash.offline_change", payload: { change, dependsOn: [] } },
      } as const;
      if (!operationId || !isSupportedPendingChange(edit)) return false;
      const entry: OfflinePendingChange = {
        id: operationId,
        edit,
        requires,
        releasesDependents: true,
        localTrash: impact,
        authoredAt,
      };
      ledger = { ...ledger, pending: [...ledger.pending, entry] };
    }
    // The durable commands are also the local overlay, so they commit together.
    store.put(ledger satisfies OfflineSyncLedger, syncKey);
    return true;
  });
  if (saved === "stale") return saved;
  if (!saved) throw new Error("Offline Trash change was not saved.");
  notifyReplicaChanged();
  return "saved";
}

function makePendingDeckChange(
  { collectionId, revision: baseRevision, syncEpoch }: CollectionCursor,
  id: string,
  change: OfflineDeckChange,
): PendingDeckChange | null {
  const operationId = createOperationId();
  if (!syncEpoch || !operationId) return null;
  const edit: PendingDeckChange = {
    version: OFFLINE_DECK_CHANGE_VERSION,
    operationId,
    collectionId,
    baseRevision,
    syncEpoch,
    command: { type: "deck.offline_change", payload: { id, change, dependsOn: [] } },
  };
  return isSupportedPendingChange(edit) ? edit : null;
}

/** One IndexedDB commit saves the whole Deck change as both its upload and local overlay. */
export async function saveOfflineDeckChange(
  expected: OfflineReplicaCheckpoint,
  input: OfflineDeckInput,
): Promise<OfflineDeckPlan | "stale"> {
  const saved = await accessReadyReplica("readwrite", (store, replica) => {
    if (!matchesCheckpoint(replica, expected)) return "stale" as const;
    const { snapshot, sync, writesAllowed } = replica;
    if (!writesAllowed || sync.needsReseed || sync.pending.length >= MAX_PENDING_CHANGES)
      return null;
    const plan = planOfflineDeckChange(
      displayOfflineSnapshot(replica),
      projectableChanges(sync, true),
      input,
    );
    if (plan.status !== "planned") return plan;
    const edit = makePendingDeckChange(snapshot.cursor, plan.id, plan.change);
    if (!edit) return null;
    const entry: OfflinePendingChange = {
      id: edit.operationId,
      edit,
      requires: [...plan.requires],
      releasesDependents: true,
      authoredAt: Date.now(),
    };
    store.put({ ...sync, pending: [...sync.pending, entry] } satisfies OfflineSyncLedger, syncKey);
    return plan;
  });
  if (saved === "stale") return saved;
  if (!saved) throw new Error("Offline Deck change was not saved.");
  if (saved.status === "planned") notifyReplicaChanged();
  return saved;
}

export async function saveOfflineRating(
  generation: string,
  input: OfflineRatingInput,
): Promise<"saved" | "stale"> {
  const saved = await accessReadyReplica("readwrite", (store, replica) => {
    if (generation !== replica.generation) return "stale";
    const { snapshot, sync, writesAllowed } = replica;
    const { collectionId, revision: baseRevision, syncEpoch } = snapshot.cursor;
    if (
      !writesAllowed ||
      !snapshot.studyUsage?.byCardId ||
      !syncEpoch ||
      sync.needsReseed ||
      sync.pending.length >= MAX_PENDING_CHANGES
    )
      return false;
    const study = readOfflineStudy(
      replica,
      input.deckId,
      input.reviewedAt,
      input.studyEarly,
      input.sessionSkippedCardIds,
    );
    if (!study?.studyCard || studyCardCheckpoint(study.studyCard) !== input.studyCardCheckpoint)
      return "stale";
    const { card, note } = study.studyCard;
    const source = ratingContext(study);
    const context = buildScheduleContextForCard(source, card, input.reviewedAt);
    const siblings = source.cards.filter((sibling) => sibling.noteId === note.id);
    const { scheduled: localRating, dayLoad } = planOfflineRating({
      card,
      rating: input.rating,
      durationMs: input.durationMs,
      context,
      siblings,
      noteTags: note.tags,
    });
    const clean = new Set(projectableChanges(sync, true).map(({ id }) => id));
    const requires = ratingDependencies(
      sync,
      study.studyCard,
      siblings,
      snapshot,
      localRating,
      context,
      { decks: source.decks, targetDeckId: input.deckId },
    );
    if (requires.some((id) => !clean.has(id) || study.skipped.has(id))) return "stale";
    const operationId = createOperationId();
    const edit = {
      version: OFFLINE_RATING_VERSION,
      operationId,
      collectionId,
      baseRevision,
      syncEpoch,
      command: {
        type: "review.offline_rate",
        payload: {
          id: createOperationId(),
          cardId: card.id,
          targetDeckId: input.deckId,
          reviewedAt: input.reviewedAt,
          studyDay: localRating.studyDay,
          rating: input.rating,
          durationMs: localRating.durationMs,
          studyEarly: input.studyEarly,
          before: offlineCardPrecondition(card),
          rules: offlineStudyRules(source, card, input.deckId, context),
          buriedSiblingIds: localRating.buriedSiblingIds,
          dayLoad,
          dependsOn: [],
        },
      },
    } as const;
    if (!isSupportedPendingChange(edit)) return false;
    const entry = {
      id: edit.operationId,
      edit,
      localRating: { ...localRating, noteId: note.id },
      requires,
      releasesDependents: true,
    };
    // One IndexedDB commit publishes both the rating's local effects and its immutable upload.
    store.put({ ...sync, pending: [...sync.pending, entry] } satisfies OfflineSyncLedger, syncKey);
    return true;
  });
  if (saved === "stale") return saved;
  if (!saved) throw new Error("Offline rating was not saved.");
  notifyReplicaChanged();
  return "saved";
}

export async function saveOfflineReviewUndo(
  generation: string,
  deckId: string,
  reviewId: string,
): Promise<"saved" | "conflict" | "unavailable"> {
  const saved = await accessReadyReplica("readwrite", (store, replica) => {
    const { snapshot, sync, writesAllowed } = replica;
    const { collectionId, revision: baseRevision, syncEpoch } = snapshot.cursor;
    if (
      generation !== replica.generation ||
      !writesAllowed ||
      !syncEpoch ||
      !canQueueReviewUndo(sync) ||
      sync.pending.length >= MAX_PENDING_CHANGES
    )
      return false;
    const target = latestOfflineReview(snapshot, sync, deckId);
    if (!target || target.reviewId !== reviewId) return false;
    const operationId = createOperationId();
    if (!operationId) return false;
    const edit = {
      version: OFFLINE_REVIEW_UNDO_VERSION,
      operationId,
      collectionId,
      baseRevision,
      syncEpoch,
      command: {
        type: "review.offline_undo",
        payload: { reviewId, ratingOperationId: target.operationId },
      },
    } as const;
    if (!isSupportedPendingChange(edit)) return false;
    const entry: OfflinePendingChange = {
      id: operationId,
      edit,
      requires: [target.id],
      releasesDependents: true,
      localUndo: target.impact,
    };
    const next: OfflineSyncLedger = { ...sync, pending: [...sync.pending, entry] };
    // With an unverified rating, the Instance may already have applied it. Keep
    // Undo queued rather than mistaking a missing receipt for incompatible work.
    if (
      dependencyReceipts(sync, entry) !== null &&
      (!projectableChanges(next, true).some(({ id }) => id === operationId) ||
        projectPendingReplica(snapshot, next).skipped.has(operationId))
    ) {
      const problem: PendingChangeProblem = {
        kind: "conflict",
        revision: baseRevision,
        message: "This Review or its coupled effects no longer match the saved state for Undo.",
      };
      store.put({ ...sync, pending: [...sync.pending, { ...entry, problem }] }, syncKey);
      return "conflict" as const;
    }
    // The inverse and its upload are one durable overlay, including across a reload.
    store.put(next, syncKey);
    return "saved" as const;
  });
  if (saved) notifyReplicaChanged();
  return saved || "unavailable";
}

function noteChangesRead(
  changes: readonly OfflinePendingChange[],
  noteId: string | undefined,
  mode: "convert" | "edit",
) {
  return changes.filter((entry) => {
    const { edit } = entry;
    if (!isSupportedPendingNoteChange(edit)) {
      return (
        (mode === "edit" && affectsLeechTag(entry, noteId)) ||
        Boolean(noteId && entry.localTrash?.noteIds.includes(noteId))
      );
    }
    return (
      edit.command.payload.id === noteId &&
      // Conversion reads fields and Cards, never Tags.
      !(mode === "convert" && edit.version === 2 && edit.command.payload.change.kind === "tags")
    );
  });
}

/** Detect changes in another tab even when the canonical cursor hasn't moved. */
export function noteEditorPendingKeys(sync: OfflineSyncLedger, noteId: string) {
  const key = (mode: "convert" | "edit") =>
    JSON.stringify(
      noteChangesRead(sync.pending, noteId, mode).map(({ edit, problem }) => [
        edit.operationId,
        problem?.kind,
      ]),
    );
  return { edit: key("edit"), convert: key("convert") };
}

export async function saveOfflineNoteAuthoring(
  expected: OfflineNoteEditorCheckpoint,
  input: OfflineAuthorInput | OfflineConversionInput,
  localAssets: ReadonlyMap<string, LocalMediaAsset> = new Map(),
) {
  const saved = await accessReadyReplica("readwrite", (store, replica) => {
    const { snapshot, sync, writesAllowed } = replica;
    const mode = "targetNoteTypeId" in input ? "convert" : "edit";
    if (
      !matchesCheckpoint(replica, expected) ||
      !writesAllowed ||
      sync.needsReseed ||
      sync.pending.length >= MAX_PENDING_CHANGES ||
      (input.noteId &&
        noteEditorPendingKeys(sync, input.noteId)[mode] !== expected.notePendingKeys?.[mode])
    )
      return null;
    const base = noteChangesRead(projectableChanges(sync), input.noteId, mode);
    if (base.length) {
      const ready = new Set(projectableChanges(sync, true).map(({ id }) => id));
      if (base.some(({ id }) => !ready.has(id)))
        return {
          status: "invalid",
          message:
            "Resolve the earlier conflict for this Note in Sync Hub before saving this edit.",
        } as const;
    }
    const { collectionId, revision: baseRevision, syncEpoch } = snapshot.cursor;
    const local = displayOfflineSnapshot(replica);
    const plan =
      "targetNoteTypeId" in input
        ? prepareOfflineNoteConversion(local, input)
        : prepareOfflineNoteAuthoring(local, input);
    if (plan?.status !== "planned") return plan;
    const { payload, cardCount } = plan;
    const operationId = createOperationId();
    const media = planMediaUploads(
      snapshot,
      sync,
      payload,
      localAssets,
      noteMediaAssetIds(local, input.noteId),
    );
    if (
      !syncEpoch ||
      !operationId ||
      !media ||
      !isValidOfflineNoteAuthoring(payload) ||
      sync.pending.length + media.uploads.length >= MAX_PENDING_CHANGES
    )
      return null;
    const edit: PendingNoteAuthoring = {
      version: OFFLINE_NOTE_AUTHOR_VERSION,
      operationId,
      collectionId,
      baseRevision,
      syncEpoch,
      command: { type: "note.offline_author", payload },
    };
    const placedIn = [...payload.cards, ...payload.transitions].map(({ deckId }) => deckId);
    if (payload.intent.kind !== "convert") placedIn.push(payload.intent.deckId);
    const requires = [
      ...new Set([
        ...base.map(({ id }) => id),
        ...deckCreationDependencies(projectableChanges(sync, true), placedIn),
        ...media.requires,
      ]),
    ];
    // The attached bytes, their uploads, and the Note change that references them commit
    // together. If storage refuses any part, nothing is queued and the editor stays unsaved.
    for (const { entry, blob } of media.uploads) {
      store.pendingMedia.put(entry.edit.command.payload.id, blob);
    }
    store.put(
      {
        ...sync,
        pending: [
          ...sync.pending,
          ...media.uploads.map(({ entry }) => entry),
          { id: operationId, edit, requires, releasesDependents: true, authoredAt: Date.now() },
        ],
      } satisfies OfflineSyncLedger,
      syncKey,
    );
    return { status: "saved", noteId: payload.id, cardCount } as const;
  });
  if (saved?.status === "saved") notifyReplicaChanged();
  return saved;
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
      store.put(
        {
          ...replica.sync,
          needsReseed: true,
          awaitingReviewReceipt: true,
        } satisfies OfflineSyncLedger,
        syncKey,
      );
      return "reseed-required";
    }
    const refreshed = advanced || pullRefreshesBaselines(snapshot, pull);
    let next = snapshot;
    if (refreshed) {
      next = applyCollectionPull(snapshot, pull);
      store.put(next satisfies CollectionSnapshot, snapshotKey);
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
    store.put(snapshot, snapshotKey);
    store.putLedger(replica.sync, ledger);
    store.put(
      {
        ...active,
        generation: crypto.randomUUID(),
        replicaId: replica.replicaId,
        writesAllowed,
      } satisfies Replica,
      activeKey,
    );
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
      replica.generation !== generation ||
      !sync.pending.some(({ edit }) => edit.operationId === operationId)
    )
      return false;
    const pending = sync.pending.map((entry) =>
      entry.edit.operationId === operationId ? { ...entry, problem } : entry,
    );
    store.put({ ...sync, pending } satisfies OfflineSyncLedger, syncKey);
    return true;
  });
  if (held) notifyReplicaChanged();
}

export type OfflineResolution =
  | { readonly kind: "keep" }
  | { readonly kind: "apply" }
  | { readonly kind: "merge"; readonly value: string };

export async function resolveOfflineChange(
  expected: OfflineReplicaView,
  target: OfflinePendingChange,
  choice: OfflineResolution,
): Promise<boolean> {
  const saved = await accessReadyReplica("readwrite", (store, replica) => {
    const { sync, snapshot } = replica;
    const entry = sync.pending.find(({ id }) => id === target.id);
    if (
      replica.generation !== expected.generation ||
      !entry ||
      entry.edit.operationId !== target.edit.operationId
    )
      return false;
    const dependencies = dependencyReceipts(sync, entry);
    if (choice.kind === "keep") {
      // Only rejected or unsent blocked work can be discarded here. An in-flight or
      // committed command may have a receipt that this tab hasn't downloaded yet.
      if (!entry.problem && dependencies !== null) return false;
      store.putLedger(sync, { ...sync, pending: sync.pending.filter(({ id }) => id !== entry.id) });
      return true;
    }
    if (
      !replica.writesAllowed ||
      sync.needsReseed ||
      entry.problem?.kind !== "conflict" ||
      (entry.problem.revision ?? Infinity) > snapshot.cursor.revision ||
      !sameCursor(snapshot.cursor, expected.snapshot.cursor) ||
      dependencies === null
    )
      return false;
    if (entry.edit.version === 7) {
      if (choice.kind !== "apply") return false;
      const { id, change } = entry.edit.command.payload;
      const resolved = resolvedDeckChange(snapshot, id, change);
      const edit = resolved && makePendingDeckChange(snapshot.cursor, id, resolved);
      if (!edit) return false;
      // The proposed result is unchanged, so the overlay and dependents keep using it.
      const pending = sync.pending.map((item) =>
        item.id === entry.id ? { ...entry, edit, problem: undefined } : item,
      );
      store.put({ ...sync, pending } satisfies OfflineSyncLedger, syncKey);
      return true;
    }
    if (entry.edit.version === 8) {
      // Reapply the attempted fields over the Instance values shown in Sync Hub.
      const change = rebaseStudySettingsChange(snapshot, entry.edit.command.payload.change);
      const edit =
        choice.kind === "apply" && change && makePendingStudySettings(snapshot.cursor, change);
      if (!edit) return false;
      const pending = sync.pending.map((item) =>
        item.id === entry.id ? { ...entry, edit, problem: undefined } : item,
      );
      store.put({ ...sync, pending } satisfies OfflineSyncLedger, syncKey);
      return true;
    }
    if (entry.edit.version !== 2) return false;
    const original = entry.original ?? entry.edit;
    const { id, change } = original.command.payload;
    const note = snapshot.notes.find((row) => row.id === id && row.trashedAt === null);
    if (!note) return false;
    let next = change;
    if (change.kind === "field") {
      const before = editableNoteField(snapshot, note, change.fieldName);
      if (before === undefined) return false;
      next = { ...change, before, value: choice.kind === "merge" ? choice.value : change.value };
    } else if (choice.kind === "merge") return false;
    const edit = makePendingNoteChange(snapshot.cursor, id, next, true);
    if (!edit) return false;
    const pending = sync.pending.map((item) =>
      item.id === entry.id
        ? {
            ...entry,
            original,
            edit,
            problem: undefined,
            releasesDependents:
              choice.kind === "apply" || (change.kind === "field" && choice.value === change.value),
          }
        : item,
    );
    store.put({ ...sync, pending } satisfies OfflineSyncLedger, syncKey);
    return true;
  });
  if (saved) notifyReplicaChanged();
  return saved === true;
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
        const ledger = store.get(syncKey);
        ledger.onsuccess = () => {
          if (
            grant !== readOfflineGrant() ||
            offlineGrantUserId(grant) !== userId ||
            !readSyncLedger(ledger.result).pending.length
          ) {
            resolve(false);
            return;
          }
          // A new generation invalidates requests and editors from the sealed grant.
          store.put({ ...current, generation: crypto.randomUUID(), grant }, activeKey);
          resolve(true);
        };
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
  if (!userId || typeof indexedDB === "undefined") return "cleared";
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
        const ledger = store.get(syncKey);
        ledger.onsuccess = () => {
          if (!canClear()) {
            resolve("access-changed");
            return;
          }
          const { pending } = readSyncLedger(ledger.result);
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
        };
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
        const existing = store.get(syncKey);
        existing.onsuccess = () => {
          if (readSyncLedger(existing.result).pending.length || grant !== readOfflineGrant()) {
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
