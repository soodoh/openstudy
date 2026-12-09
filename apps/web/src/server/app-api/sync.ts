import { LEGACY_COLLECTION_PULL_VERSION, OFFLINE_NOTE_EDIT_HEADER } from "@openstudy/domain";
import { commandErrorResponse, jsonNoStore, verifyOfflineSyncUser } from "../route-helpers";
import type { CollectionQueryResult } from "../runtime-registry";
import {
  type AppApiCaller,
  customOp,
  mediaUploadForm,
  mutationOp,
  queryOp,
  reject,
} from "./operation";

/**
 * Offline sync (ADR-0009): the pull, Pending Change and offline Media Asset uploads, and the
 * snapshot and reseed. Every operation verifies the origin, GETs included. The order is 503
 * (not ready), 403 (origin), 401 (session), then for uploads 412 (the replica's User is not the
 * session's) before the body is read, then 400 for a body that is not JSON. See "Upload status
 * contract" in docs/web-runtime/offline-pending-changes.md.
 */

/** The replica's `OFFLINE_SYNC_USER_HEADER` must name the session's User (412). */
function sameReplicaUser(caller: AppApiCaller<"session">, request: Request): Response | null {
  return verifyOfflineSyncUser(request, caller.session.user.id);
}

function snapshotResponse<T>(caller: AppApiCaller<"session">, result: CollectionQueryResult<T>) {
  if (!result.ok) return jsonNoStore({ error: result.error }, result.status);
  const response = jsonNoStore(result.data, 200);
  if (caller.runtime.allowsOfflineNoteEdits()) response.headers.set(OFFLINE_NOTE_EDIT_HEADER, "1");
  return response;
}

function digits(value: string | null): number | null {
  return value && /^\d+$/.test(value) ? Number(value) : null;
}

export const SYNC_OPERATIONS = [
  queryOp({
    method: "GET",
    path: "/api/collection/sync",
    gate: "session",
    verifyOrigin: true,
    parse({ url }) {
      const params = url.searchParams;
      return {
        cursor: {
          collectionId: params.get("collectionId") ?? "",
          revision: digits(params.get("revision")) ?? Number.NaN,
          syncEpoch: params.get("syncEpoch") ?? undefined,
        },
        version: digits(params.get("version")) ?? LEGACY_COLLECTION_PULL_VERSION,
      };
    },
    run: (caller, input) => caller.collection.getCollectionChanges(input.cursor, input.version),
    key: null,
  }),
  mutationOp({
    method: "POST",
    path: "/api/collection/sync",
    gate: "session",
    guard: sameReplicaUser,
    parse: (request) => request.jsonValue(),
    run: (caller, change) => caller.collection.applyOfflineChange(change),
    body: () => ({}),
    status: 200,
  }),
  customOp({
    method: "POST",
    path: "/api/collection/sync/media",
    gate: "session",
    guard: sameReplicaUser,
    async parse({ request }) {
      const { form, file } = await mediaUploadForm(request);
      let change: unknown;
      try {
        const raw = form.get("change");
        change = typeof raw === "string" ? JSON.parse(raw) : null;
      } catch {
        reject(400, "Invalid offline Media Asset upload.");
      }
      return { change, bytes: file.stream() };
    },
    async handle(caller, input) {
      const result = await caller.collection.uploadOfflineMediaAsset(input.change, input.bytes);
      return result.ok
        ? jsonNoStore({ receipt: result.receipt, mediaAsset: result.data.mediaAsset }, 200)
        : commandErrorResponse(result);
    },
  }),
  customOp({
    method: "GET",
    path: "/api/collection/snapshot",
    gate: "session",
    verifyOrigin: true,
    parse: () => undefined,
    handle: (caller) => snapshotResponse(caller, caller.collection.getCollectionSnapshot()),
  }),
  customOp({
    method: "POST",
    path: "/api/collection/snapshot",
    gate: "session",
    guard: sameReplicaUser,
    parse: (request) => request.jsonValue(),
    handle: (caller, input) => snapshotResponse(caller, caller.collection.reseedCollection(input)),
  }),
] as const;
