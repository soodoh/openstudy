import type { MediaAsset, StudyDay } from "@openstudy/domain";
import { getStudyDay } from "@openstudy/scheduler";
import { fetchSignedMediaUrls } from "../lib/media-capability-refresh";
import { buildDeckMediaWindow, type DeckMediaWindow } from "./deck-media-window";
import {
  type DeckMediaAttempt,
  type DownloadedMediaState,
  downloadedMediaBytes,
  downloadedMediaChannel,
  isStorageQuotaError,
  notifyDownloadedMediaChanged,
  type ReplicaDownloadedMediaStore,
} from "./downloaded-media-store";
import { readOfflineGrant } from "./identity";
import {
  accessOfflineDownloadedMedia,
  type OfflineReplicaOwner,
  type OfflineReplicaView,
  readOfflineReplica,
} from "./replica";
import { syncOfflineCollection } from "./replica-sync";
import { projectPendingReplica } from "./sync-ledger";

const signBatchSize = 100;
const replicaChanged = "The offline Collection changed. Try again.";

class DeckMediaError extends Error {}

export function deckMediaErrorMessage(error: unknown): string {
  return error instanceof DeckMediaError
    ? error.message
    : "Could not update offline media. Try again.";
}

export function projectDeckMedia(replica: OfflineReplicaView, studyDay: StudyDay) {
  return buildDeckMediaWindow(
    projectPendingReplica(replica.snapshot, replica.sync, studyDay).snapshot,
    studyDay,
  );
}

export function deckMediaReadiness(
  window: DeckMediaWindow,
  state: DownloadedMediaState,
  deckId: string,
) {
  const attempt = state.decks.get(deckId);
  const newlyNeeded = new Set<string>();
  const stillNeeded = new Set<string>();
  let newlyEligible = 0;
  if (attempt) {
    for (const [id, assets] of window.assetsByCard) {
      const missing = assets.filter((assetId) => !state.copies.has(assetId));
      if (attempt.cardIds.has(id)) {
        for (const assetId of missing) stillNeeded.add(assetId);
      } else if (missing.length) {
        newlyEligible++;
        for (const assetId of missing) newlyNeeded.add(assetId);
      }
    }
  }
  let available = 0;
  let budgetPaused = 0;
  let incomplete = 0;
  for (const id of window.assetIds) {
    if (state.copies.has(id)) available++;
    else if (attempt?.budgetPausedIds.has(id)) budgetPaused++;
    else if (attempt && (stillNeeded.has(id) || !newlyNeeded.has(id))) incomplete++;
  }
  return {
    available,
    required: window.assetIds.size,
    prepared: Boolean(attempt),
    budgetPaused,
    incomplete,
    newlyEligible,
  };
}

export type DeckMediaReadiness = ReturnType<typeof deckMediaReadiness>;

export function readDownloadedMediaState(
  owner: OfflineReplicaOwner,
): Promise<DownloadedMediaState | null> {
  return accessOfflineDownloadedMedia(owner, "readonly", (store) => store.read((state) => state));
}

/** The browser's quota is shared with the shell and Collection, not reserved for media. */
export async function browserMediaCeiling(downloadedBytes: number): Promise<number> {
  const estimate = await navigator.storage?.estimate?.().catch(() => undefined);
  if (estimate?.quota === undefined || estimate.usage === undefined) return Infinity;
  return Math.max(0, Math.floor(estimate.quota - Math.max(0, estimate.usage - downloadedBytes)));
}

async function updateMedia<T>(
  owner: OfflineReplicaOwner,
  update: (store: ReplicaDownloadedMediaStore, state: DownloadedMediaState) => T,
) {
  const result = await accessOfflineDownloadedMedia(owner, "readwrite", (store) =>
    store.read((state) => update(store, state)),
  );
  if (result === null) throw new DeckMediaError(replicaChanged);
  notifyDownloadedMediaChanged();
  return result;
}

function withMediaLock(run: () => Promise<void>): Promise<void> {
  // Writes also check the budget in IndexedDB; this lock avoids duplicate transfers across tabs.
  return navigator.locks
    ? navigator.locks.request(downloadedMediaChannel, { ifAvailable: true }, async (lock) => {
        if (!lock)
          throw new DeckMediaError(
            "Another tab is managing offline media. Try again when it finishes.",
          );
        await run();
      })
    : run();
}

export function setDownloadedMediaBudget(owner: OfflineReplicaOwner, bytes: number): Promise<void> {
  return withMediaLock(async () => {
    const state = await readDownloadedMediaState(owner);
    if (!state) throw new DeckMediaError(replicaChanged);
    const ceiling = await browserMediaCeiling(downloadedMediaBytes(state));
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > ceiling) {
      throw new DeckMediaError("Choose a budget within this browser’s current storage limit.");
    }
    await updateMedia(owner, (store, current) => store.save({ ...current, budgetBytes: bytes }));
  });
}

async function currentMediaReplica(expected: OfflineReplicaView): Promise<OfflineReplicaView> {
  const replica = await readOfflineReplica(expected.snapshot.collection.userId);
  if (replica?.generation !== expected.generation || replica.grant !== expected.grant) {
    throw new DeckMediaError(replicaChanged);
  }
  return replica;
}

export function reclaimDownloadedMedia(owner: OfflineReplicaView, deckId?: string): Promise<void> {
  return withMediaLock(async () => {
    const replica = await currentMediaReplica(owner);
    const windows = projectDeckMedia(replica, getStudyDay(Date.now(), replica.snapshot.collection));
    await updateMedia(replica, (store, state) => {
      const decks = new Map(state.decks);
      if (deckId) decks.delete(deckId);
      const keep = new Set<string>();
      for (const id of decks.keys()) {
        for (const assetId of windows.get(id)?.assetIds ?? []) keep.add(assetId);
      }
      const copies = new Map(state.copies);
      for (const id of copies.keys()) {
        if (keep.has(id)) continue;
        store.removeCopy(id);
        copies.delete(id);
      }
      store.save({ ...state, decks, copies });
    });
  });
}

function saveAttempt(
  store: ReplicaDownloadedMediaStore,
  state: DownloadedMediaState,
  deckId: string,
  attempt: DeckMediaAttempt,
) {
  store.save({ ...state, decks: new Map(state.decks).set(deckId, attempt) });
}

async function fetchMediaCopy(asset: MediaAsset, signedUrl?: string): Promise<Blob | null> {
  if (!signedUrl) return null;
  try {
    const url = new URL(signedUrl);
    if (
      url.origin !== location.origin ||
      url.pathname !== `/api/media/${encodeURIComponent(asset.id)}`
    )
      return null;
    const response = await fetch(url, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
    });
    if (response.status !== 200 || response.headers.get("etag") !== `"${asset.sha256}"`)
      return null;
    const blob = await response.blob();
    return blob.size === asset.byteSize ? blob : null;
  } catch {
    return null;
  }
}

function fits(state: DownloadedMediaState, size: number, ceiling: number) {
  return downloadedMediaBytes(state) + size <= Math.min(state.budgetBytes, ceiling);
}

async function downloadDeckCopies(
  replica: OfflineReplicaView,
  deckId: string,
  window: DeckMediaWindow,
) {
  const start = await updateMedia(replica, (store, state) => {
    saveAttempt(store, state, deckId, {
      cardIds: new Set(window.assetsByCard.keys()),
      assetIds: window.assetIds,
      budgetPausedIds: new Set(),
    });
    return state;
  });
  const ceiling = await browserMediaCeiling(downloadedMediaBytes(start));
  const missing = [...window.assetIds].filter((id) => !start.copies.has(id));
  const metadata = new Map(replica.snapshot.mediaAssets.map((asset) => [asset.id, asset]));
  const offlineUserId = replica.snapshot.collection.userId;

  async function pause(assetId: string) {
    await updateMedia(replica, (store, state) => {
      const attempt = state.decks.get(deckId);
      if (attempt?.assetIds.has(assetId) && !state.copies.has(assetId)) {
        saveAttempt(store, state, deckId, {
          ...attempt,
          budgetPausedIds: new Set(attempt.budgetPausedIds).add(assetId),
        });
      }
    });
  }

  for (let offset = 0; offset < missing.length; offset += signBatchSize) {
    const batch = missing.slice(offset, offset + signBatchSize);
    let urls: Readonly<Record<string, string>> | undefined;
    for (const id of batch) {
      const state = await readDownloadedMediaState(replica);
      if (!state?.decks.has(deckId) || replica.grant !== readOfflineGrant()) return;
      const asset = metadata.get(id);
      if (!asset || state.copies.has(id)) continue;
      if (!fits(state, asset.byteSize, ceiling)) {
        await pause(id);
        continue;
      }
      // Persist each whole file before starting the next. Capability URLs are never persisted.
      if (!urls) {
        try {
          ({ urls } = await fetchSignedMediaUrls(batch, {
            offlineUserId,
            signal: AbortSignal.timeout(15_000),
          }));
        } catch {
          return;
        }
      }
      if (replica.grant !== readOfflineGrant()) return;
      const blob = await fetchMediaCopy(asset, Object.hasOwn(urls, id) ? urls[id] : undefined);
      if (!blob) continue;
      try {
        const stored = await updateMedia(replica, (store, current) => {
          if (!current.decks.get(deckId)?.assetIds.has(id) || current.copies.has(id)) return true;
          if (!fits(current, blob.size, ceiling)) return false;
          store.storeCopy(id, blob);
          store.save({ ...current, copies: new Map(current.copies).set(id, blob.size) });
          return true;
        });
        if (!stored) await pause(id);
      } catch (error) {
        if (isStorageQuotaError(error)) await pause(id);
        else throw error;
      }
    }
  }
}

export function prepareDeckMedia(owner: OfflineReplicaView, deckId: string): Promise<void> {
  return withMediaLock(async () => {
    const userId = owner.snapshot.collection.userId;
    if (owner.grant !== readOfflineGrant()) throw new DeckMediaError(replicaChanged);
    await syncOfflineCollection(userId, { afterCurrent: true });
    const replica = await currentMediaReplica(owner);
    if (replica.sync.needsReseed)
      throw new DeckMediaError("Refresh your offline Collection before preparing this Deck.");
    const window = projectDeckMedia(
      replica,
      getStudyDay(Date.now(), replica.snapshot.collection),
    ).get(deckId);
    if (!window) throw new DeckMediaError("This Deck is no longer available.");
    await downloadDeckCopies(replica, deckId, window);
  });
}
