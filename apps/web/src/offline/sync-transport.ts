import {
  OFFLINE_SYNC_USER_HEADER,
  type PendingMediaUpload,
  type SupportedPendingChange,
} from "@openstudy/domain";

/**
 * The HTTP requests offline sync makes to the Instance. Each answers the raw `Response`, so
 * status and body handling stay with the caller; a rejected promise is a transport failure.
 */
export interface SyncTransport {
  /** Reads Collection changes after the replica's cursor. */
  pull(query: URLSearchParams): Promise<Response>;
  /** Uploads one Pending Change for the expected User. */
  postChange(userId: string, payload: SupportedPendingChange): Promise<Response>;
  /** Uploads a Media Asset's saved bytes with its immutable Pending Change. */
  postMedia(userId: string, change: PendingMediaUpload, file: Blob): Promise<Response>;
  /** Requests a fresh snapshot and receipt checks for the submitted Pending Changes. */
  postSnapshot(userId: string, body: object): Promise<Response>;
}

const syncPath = "/api/collection/sync";

function requestOptions(): RequestInit {
  return { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15_000) };
}

function post(userId: string, path: string, body: object): Promise<Response> {
  return fetch(path, {
    ...requestOptions(),
    method: "POST",
    headers: { "content-type": "application/json", [OFFLINE_SYNC_USER_HEADER]: userId },
    body: JSON.stringify(body),
  });
}

/** The browser `fetch` adapter: same-origin, uncached, no redirects, with request timeouts. */
export const fetchSyncTransport: SyncTransport = {
  pull: (query) => fetch(`${syncPath}?${query}`, requestOptions()),
  postChange: (userId, payload) => post(userId, syncPath, payload),
  postMedia(userId, change, file) {
    const form = new FormData();
    form.set("change", JSON.stringify(change));
    form.set("file", file, change.command.payload.originalFilename);
    return fetch(`${syncPath}/media`, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(120_000),
      method: "POST",
      headers: { [OFFLINE_SYNC_USER_HEADER]: userId },
      body: form,
    });
  },
  postSnapshot: (userId, body) => post(userId, "/api/collection/snapshot", body),
};
