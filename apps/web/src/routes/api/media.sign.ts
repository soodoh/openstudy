import { createFileRoute } from "@tanstack/react-router";
import { jsonNoStore, requireAuthenticatedApiRequest } from "../../server/route-helpers";

export const Route = createFileRoute("/api/media/sign")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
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

        const result = gate.runtime.signMediaAssets(gate.session.user.id, {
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
