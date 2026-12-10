import type { CollectionSnapshot } from "@openstudy/domain";
import { notifyDownloadedMediaChanged } from "./downloaded-media-store";
import { withoutOfflineEditors } from "./editor-lock";
import { readOfflineIdentity } from "./identity";
import { projectPendingSnapshot } from "./pending-overlay";
import type { OfflineReplicaView } from "./replica-access";
import { createReplicaLifecycle, type ReplicaLifecycleHost } from "./replica-lifecycle";
import { hasReplicaStorage, indexedDbReplicaDatabase, replicaChannel } from "./replica-store";
import { prepareOfflineShell } from "./shell-client";

export type {
  OfflineReplicaCheckpoint,
  OfflineReplicaOwner,
  OfflineReplicaView,
} from "./replica-access";

const browserReplicaHost: ReplicaLifecycleHost = {
  database: indexedDbReplicaDatabase,
  cookies: () => document.cookie,
  origin: () => location.origin,
  canLock: () => Boolean(navigator.locks),
  notifyReplica: () => notifyReplicaChanged(),
  notifyDownloadedMedia: () => notifyDownloadedMediaChanged(),
  withoutEditors: withoutOfflineEditors,
  downloadSnapshot: () =>
    fetch("/api/collection/snapshot", { cache: "no-store", redirect: "error" }),
  prepareShell: prepareOfflineShell,
};

/** The replica lifecycle over IndexedDB; every host member reads the DOM only when called. */
export const browserReplica = createReplicaLifecycle(browserReplicaHost);

/** The replica gates over the browser. */
export const replicaAccess = browserReplica.access;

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

export const hasLocalGrant = browserReplica.hasLocalGrant;
export const hasOfflineCollection = browserReplica.hasCollection;

/** Media uses the same grant and generation gate without reading the structured snapshot per file. */
export const accessOfflineDownloadedMedia = replicaAccess.downloadedMedia;

export const readOfflineReplica = browserReplica.readReplica;

/** Reads the saved bytes of Media Assets this device still holds for upload. */
export const readOfflinePendingMedia = browserReplica.readPendingMedia;

export function displayOfflineSnapshot({ snapshot, sync }: OfflineReplicaView): CollectionSnapshot {
  return projectPendingSnapshot(snapshot, sync);
}

// Called only with an active session confirmed by the Instance. A new grant for
// the same User can recover sealed work; a different User never opens this slot.
export const recoverOfflineCollection = browserReplica.recover;

/** Clear only the captured User's slot, checking the ledger in the deletion transaction. */
export function clearOfflineCollection(
  grant: string,
  mode: Parameters<typeof browserReplica.clear>[1],
): ReturnType<typeof browserReplica.clear> {
  if (!hasReplicaStorage()) return Promise.resolve("cleared");
  return browserReplica.clear(grant, mode);
}

export const removeOfflineCollection = browserReplica.remove;

export const seedOfflineCollection = browserReplica.seed;
