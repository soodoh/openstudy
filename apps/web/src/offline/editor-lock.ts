const editorLock = "openstudy-offline-note-editor";

export class OfflineEditorOpenError extends Error {
  constructor() {
    super("Close the offline Note editor in the other tab first.");
    this.name = "OfflineEditorOpenError";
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
    if (!lock) throw new OfflineEditorOpenError();
    return changeReplica();
  });
}
