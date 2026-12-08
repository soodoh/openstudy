import type { ReplicaRecords } from "./replica-store";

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

/** The downloaded-media records of one User's slot. */
export function replicaDownloadedMediaStore(records: ReplicaRecords, userId: string) {
  const stateKey = [userId, "downloaded-media"];
  function copyKey(id: string) {
    return [...stateKey, id];
  }
  return {
    read<T>(withState: (state: DownloadedMediaState) => T): Promise<T> {
      // A throw from `withState` aborts the transaction with that error.
      return new Promise<T>((resolve) => {
        records.get(stateKey, (value) =>
          resolve(withState((value as DownloadedMediaState | undefined) ?? empty)),
        );
      });
    },
    save: (state: DownloadedMediaState) => records.put(stateKey, state),
    storeCopy: (id: string, blob: Blob) => records.put(copyKey(id), blob),
    /** Reads the downloaded copies that exist; absent ids are simply left out. */
    readCopies(ids: readonly string[]): Promise<ReadonlyMap<string, Blob>> {
      const copies = new Map<string, Blob>();
      return Promise.all(
        ids.map(
          (id) =>
            new Promise<void>((resolve) => {
              records.get(copyKey(id), (value) => {
                if (value instanceof Blob) copies.set(id, value);
                resolve();
              });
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
          else records.delete(copyKey(id));
        }
      } else {
        records.deleteUnder(stateKey);
      }
      if (copies.size === state.copies.size) return false;
      records.put(stateKey, { ...state, copies } satisfies DownloadedMediaState);
      return true;
    },
    clear() {
      records.deleteUnder(stateKey);
      records.delete(stateKey);
    },
  };
}

export type ReplicaDownloadedMediaStore = ReturnType<typeof replicaDownloadedMediaStore>;
