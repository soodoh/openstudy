const setupFailureMessages = {
  registration:
    "Could not register the service worker. Check this Instance’s HTTPS certificate and your browser’s service worker settings.",
  precache: "Could not prepare the cached app shell. Reconnect and try again.",
  snapshot:
    "Could not download the Collection snapshot. Check your connection and sign in again if needed.",
  storage:
    "Could not save the offline Collection in browser storage. Check storage permissions and available space.",
  identity: "Offline access changed during setup. Sign in and try again.",
} as const;

/** Safe to show in Sync Hub; never includes response bodies, URLs or browser exceptions. */
export class OfflineSetupError extends Error {
  constructor(stage: keyof typeof setupFailureMessages) {
    super(setupFailureMessages[stage]);
    this.name = "OfflineSetupError";
  }
}
