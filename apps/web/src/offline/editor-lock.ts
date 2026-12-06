const editorLock = "openstudy-offline-note-editor";

export class OfflineCollectionBusyError extends Error {
  constructor() {
    super(
      "Another tab is editing a Note or updating the offline Collection. Close the editor or wait, then try again.",
    );
    this.name = "OfflineCollectionBusyError";
  }
}

export function protectOfflineEditor(
  signal: AbortSignal,
  untilClosed: () => Promise<void>,
): Promise<void> {
  return navigator.locks.request(editorLock, { mode: "shared", signal }, untilClosed);
}

/** A tab may have an unsaved edit even when the durable ledger is empty. */
export function withoutOfflineEditors<T>(changeReplica: () => Promise<T>): Promise<T> {
  if (!navigator.locks) return changeReplica();
  return navigator.locks.request(editorLock, { ifAvailable: true }, (lock) => {
    if (!lock) throw new OfflineCollectionBusyError();
    return changeReplica();
  });
}
