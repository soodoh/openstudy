export const MIB = 1024 ** 2;
export const DEFAULT_DOWNLOADED_MEDIA_BUDGET = 250 * MIB;
export const downloadedMediaChannel = "openstudy-downloaded-media";

export interface DeckMediaPreparation {
  readonly cardIds: ReadonlySet<string>;
  readonly assetIds: ReadonlySet<string>;
  readonly budgetPausedIds: ReadonlySet<string>;
}

export interface DownloadedMediaState {
  readonly budgetBytes: number;
  readonly copies: ReadonlyMap<string, number>;
  readonly decks: ReadonlyMap<string, DeckMediaPreparation>;
}

const empty: DownloadedMediaState = {
  budgetBytes: DEFAULT_DOWNLOADED_MEDIA_BUDGET,
  copies: new Map(),
  decks: new Map(),
};

export function downloadedMediaBytes({ copies }: DownloadedMediaState): number {
  let bytes = 0;
  for (const size of copies.values()) bytes += size;
  return bytes;
}

export function notifyDownloadedMediaChanged() {
  if (typeof BroadcastChannel === "undefined") {
    window.dispatchEvent(new Event(downloadedMediaChannel));
  } else {
    const channel = new BroadcastChannel(downloadedMediaChannel);
    channel.postMessage("changed");
    channel.close();
  }
}

export function subscribeToDownloadedMedia(onChange: () => void) {
  const channel =
    typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(downloadedMediaChannel);
  channel?.addEventListener("message", onChange);
  window.addEventListener(downloadedMediaChannel, onChange);
  window.addEventListener("focus", onChange);
  return () => {
    channel?.close();
    window.removeEventListener(downloadedMediaChannel, onChange);
    window.removeEventListener("focus", onChange);
  };
}

export function isStorageQuotaError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "QuotaExceededError";
}

export function replicaDownloadedMediaStore(store: IDBObjectStore, userId: string) {
  const stateKey = [userId, "downloaded-media"];
  const copiesRange = () => IDBKeyRange.bound(stateKey, [...stateKey, []], true, true);
  function copyKey(id: string) {
    return [...stateKey, id];
  }
  return {
    read<T>(withState: (state: DownloadedMediaState) => T): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        const request = store.get(stateKey);
        request.onsuccess = () => {
          try {
            resolve(withState((request.result as DownloadedMediaState | undefined) ?? empty));
          } catch (error) {
            store.transaction.abort();
            reject(error);
          }
        };
      });
    },
    save: (state: DownloadedMediaState) => store.put(state, stateKey),
    storeCopy: (id: string, blob: Blob) => store.put(blob, copyKey(id)),
    /** Reads the downloaded copies that exist; absent ids are simply left out. */
    readCopies(ids: readonly string[]): Promise<ReadonlyMap<string, Blob>> {
      const copies = new Map<string, Blob>();
      return Promise.all(
        ids.map(
          (id) =>
            new Promise<void>((resolve, reject) => {
              const request = store.get(copyKey(id));
              request.onsuccess = () => {
                if (request.result instanceof Blob) copies.set(id, request.result);
                resolve();
              };
              request.onerror = () => reject(request.error);
            }),
        ),
      ).then(() => copies);
    },
    discardCopies(state: DownloadedMediaState, keep?: ReadonlySet<string>) {
      if (!state.copies.size) return false;
      const copies = new Map<string, number>();
      if (keep) {
        for (const [id, size] of state.copies) {
          if (keep.has(id)) copies.set(id, size);
          else store.delete(copyKey(id));
        }
      } else {
        store.delete(copiesRange());
      }
      if (copies.size === state.copies.size) return false;
      store.put({ ...state, copies } satisfies DownloadedMediaState, stateKey);
      return true;
    },
    clear() {
      store.delete(copiesRange());
      store.delete(stateKey);
    },
  };
}

export type ReplicaDownloadedMediaStore = ReturnType<typeof replicaDownloadedMediaStore>;
