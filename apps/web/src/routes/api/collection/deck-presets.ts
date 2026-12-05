import type { DeckPresetConfig } from "@openstudy/domain";
import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  parseOptionalBaseRevision,
  requireAuthenticatedApiRequest,
} from "../../../server/route-helpers";

export const Route = createFileRoute("/api/collection/deck-presets")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request);
        if (!gate.ok) {
          return gate.response;
        }

        const overviewRes = gate.runtime.getCollectionOverview(gate.session.user.id);
        if (!overviewRes.ok) {
          return jsonNoStore({ error: overviewRes.error }, overviewRes.status);
        }

        return jsonNoStore(
          {
            presets: overviewRes.data.presets,
            defaultPresetId: overviewRes.data.defaultPresetId,
            overview: overviewRes.data,
          },
          200,
        );
      },

      POST: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        let body: {
          id?: unknown;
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

        if (typeof body.name !== "string" || body.name.trim().length === 0) {
          return jsonNoStore({ error: "name is required." }, 400);
        }
        if (!body.config || typeof body.config !== "object") {
          return jsonNoStore({ error: "config is required." }, 400);
        }

        const result = gate.runtime.createDeckPreset(gate.session.user.id, {
          id: typeof body.id === "string" ? body.id : undefined,
          name: body.name,
          config: body.config as DeckPresetConfig,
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
          result.status,
        );
      },
    },
  },
});
