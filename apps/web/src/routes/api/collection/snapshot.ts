import { OFFLINE_NOTE_EDIT_HEADER } from "@openstudy/domain";
import { createFileRoute } from "@tanstack/react-router";
import {
  jsonNoStore,
  requireAuthenticatedApiRequest,
  verifyOfflineSyncUser,
} from "../../../server/route-helpers";
import type { CollectionQueryResult } from "../../../server/runtime-registry";

function snapshotResponse<T>(result: CollectionQueryResult<T>, allowsEdits: boolean): Response {
  if (!result.ok) return jsonNoStore({ error: result.error }, result.status);
  const response = jsonNoStore(result.data, 200);
  if (allowsEdits) response.headers.set(OFFLINE_NOTE_EDIT_HEADER, "1");
  return response;
}

export const Route = createFileRoute("/api/collection/snapshot")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) return gate.response;
        return snapshotResponse(
          gate.runtime.getCollectionSnapshot(gate.session.user.id),
          gate.runtime.allowsOfflineNoteEdits(),
        );
      },
      POST: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) return gate.response;
        const mismatch = verifyOfflineSyncUser(request, gate.session.user.id);
        if (mismatch) return mismatch;
        let input: unknown;
        try {
          input = await request.json();
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }
        return snapshotResponse(
          gate.runtime.reseedCollection(gate.session.user.id, input),
          gate.runtime.allowsOfflineNoteEdits(),
        );
      },
    },
  },
});
