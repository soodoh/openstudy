import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  requireAuthenticatedApiRequest,
} from "../../server/route-helpers";
import { getGlobalInstanceRuntime } from "../../server/runtime-registry";

export const Route = createFileRoute("/api/media/$mediaAssetId")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const mediaAssetId = params.mediaAssetId?.trim();
        if (!mediaAssetId) {
          return jsonNoStore({ error: "mediaAssetId is required." }, 400);
        }
        return getGlobalInstanceRuntime().serveSignedMediaRequest(mediaAssetId, request);
      },

      HEAD: async ({ request, params }) => {
        const mediaAssetId = params.mediaAssetId?.trim();
        if (!mediaAssetId) {
          return new Response(null, { status: 400, headers: { "cache-control": "no-store" } });
        }
        return getGlobalInstanceRuntime().serveSignedMediaRequest(mediaAssetId, request);
      },

      OPTIONS: async ({ request, params }) => {
        const mediaAssetId = params.mediaAssetId?.trim() ?? "";
        return getGlobalInstanceRuntime().serveSignedMediaRequest(mediaAssetId, request);
      },

      DELETE: async ({ request, params }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        const mediaAssetId = params.mediaAssetId?.trim();
        if (!mediaAssetId) {
          return jsonNoStore({ error: "mediaAssetId is required." }, 400);
        }

        const url = new URL(request.url);
        const operationId = url.searchParams.get("operationId")?.trim() || undefined;
        const baseRevisionRaw = url.searchParams.get("baseRevision")?.trim();
        const baseRevision =
          baseRevisionRaw && /^\d+$/.test(baseRevisionRaw) ? Number(baseRevisionRaw) : undefined;

        const result = gate.runtime.deleteMediaAsset(gate.session.user.id, {
          mediaAssetId,
          operationId,
          baseRevision,
        });

        if (!result.ok) {
          return commandErrorResponse(result);
        }

        return jsonNoStore(
          {
            mediaAssetId: result.data.mediaAssetId,
            receipt: result.receipt,
          },
          result.status,
        );
      },
    },
  },
});
