import type { DeckPresetConfig } from "@openstudy/domain";
import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  parseOptionalBaseRevision,
  requireAuthenticatedApiRequest,
} from "../../../server/route-helpers";

export const Route = createFileRoute("/api/collection/deck-presets/$presetId")({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        const presetId = params.presetId;
        if (!presetId) {
          return jsonNoStore({ error: "presetId is required." }, 400);
        }

        let body: {
          name?: unknown;
          config?: unknown;
          operationId?: unknown;
          baseRevision?: unknown;
        };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        const hasName = body.name !== undefined;
        const hasConfig = body.config !== undefined;
        if (!hasName && !hasConfig) {
          return jsonNoStore({ error: "Provide name and/or config to update." }, 400);
        }
        if (hasName && typeof body.name !== "string") {
          return jsonNoStore({ error: "name must be a string." }, 400);
        }
        if (hasConfig && (!body.config || typeof body.config !== "object")) {
          return jsonNoStore({ error: "config must be an object." }, 400);
        }

        const result = gate.runtime.updateDeckPreset(gate.session.user.id, {
          presetId,
          ...(hasName ? { name: body.name as string } : {}),
          ...(hasConfig ? { config: body.config as DeckPresetConfig } : {}),
          operationId: typeof body.operationId === "string" ? body.operationId : undefined,
          baseRevision: parseOptionalBaseRevision(body.baseRevision),
        });

        if (!result.ok) {
          return commandErrorResponse(result);
        }

        const overviewRes = gate.runtime.getCollectionOverview(gate.session.user.id);
        return jsonNoStore(
          {
            presetId: result.data.presetId,
            receipt: result.receipt,
            ...(overviewRes.ok ? { overview: overviewRes.data } : {}),
          },
          200,
        );
      },

      DELETE: async ({ request, params }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        const presetId = params.presetId;
        if (!presetId) {
          return jsonNoStore({ error: "presetId is required." }, 400);
        }

        let body: { operationId?: unknown; baseRevision?: unknown } = {};
        if (request.headers.get("content-type")?.includes("application/json")) {
          try {
            body = (await request.json()) as typeof body;
          } catch {
            return jsonNoStore({ error: "Invalid JSON payload." }, 400);
          }
        }

        const result = gate.runtime.deleteDeckPreset(gate.session.user.id, {
          presetId,
          operationId: typeof body.operationId === "string" ? body.operationId : undefined,
          baseRevision: parseOptionalBaseRevision(body.baseRevision),
        });

        if (!result.ok) {
          return commandErrorResponse(result);
        }

        const overviewRes = gate.runtime.getCollectionOverview(gate.session.user.id);
        return jsonNoStore(
          {
            presetId: result.data.presetId,
            receipt: result.receipt,
            ...(overviewRes.ok ? { overview: overviewRes.data } : {}),
          },
          200,
        );
      },
    },
  },
});
