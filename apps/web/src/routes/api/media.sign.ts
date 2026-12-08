import { OFFLINE_SYNC_USER_HEADER } from "@openstudy/domain";
import { createFileRoute } from "@tanstack/react-router";
import {
  jsonNoStore,
  requireAuthenticatedApiRequest,
  verifyOfflineSyncUser,
} from "../../server/route-helpers";
import { mediaViewerOf } from "../../server/runtime-registry";

export const Route = createFileRoute("/api/media/sign")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        if (request.headers.has(OFFLINE_SYNC_USER_HEADER)) {
          const mismatch = verifyOfflineSyncUser(request, gate.session.user.id);
          if (mismatch) return mismatch;
        }

        let body: { mediaAssetIds?: unknown };
        try {
          body = (await request.json()) as { mediaAssetIds?: unknown };
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        if (
          !Array.isArray(body.mediaAssetIds) ||
          !body.mediaAssetIds.every((id) => typeof id === "string")
        ) {
          return jsonNoStore({ error: "mediaAssetIds must be an array of strings." }, 400);
        }

        const result = gate.runtime.signMediaAssets(mediaViewerOf(gate.session), {
          mediaAssetIds: body.mediaAssetIds,
        });

        if (!result.ok) {
          return jsonNoStore({ error: result.error }, result.status);
        }

        return jsonNoStore(result.data, 200);
      },
    },
  },
});
