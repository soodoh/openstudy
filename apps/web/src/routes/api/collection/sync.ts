import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  requireAuthenticatedApiRequest,
  verifyOfflineSyncUser,
} from "../../../server/route-helpers";

export const Route = createFileRoute("/api/collection/sync")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) return gate.response;
        const params = new URL(request.url).searchParams;
        const revision = params.get("revision");
        const version = params.get("version");
        const result = gate.runtime.getCollectionChanges(
          gate.session.user.id,
          {
            collectionId: params.get("collectionId") ?? "",
            revision: revision && /^\d+$/.test(revision) ? Number(revision) : Number.NaN,
            syncEpoch: params.get("syncEpoch") ?? undefined,
          },
          // Shells older than the version parameter can apply only Note, Card, and Tag rows.
          version && /^\d+$/.test(version) ? Number(version) : 1,
        );
        return result.ok
          ? jsonNoStore(result.data, 200)
          : jsonNoStore({ error: result.error }, result.status);
      },
      POST: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) return gate.response;
        const mismatch = verifyOfflineSyncUser(request, gate.session.user.id);
        if (mismatch) return mismatch;
        let body: unknown;
        try {
          body = await request.json();
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }
        const result = gate.runtime.applyOfflineChange(gate.session.user.id, body);
        return result.ok
          ? jsonNoStore({ receipt: result.receipt }, 200)
          : commandErrorResponse(result);
      },
    },
  },
});
