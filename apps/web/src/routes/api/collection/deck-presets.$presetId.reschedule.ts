import type { RescheduleMode } from "@openstudy/domain";
import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  parseOptionalBaseRevision,
  requireAuthenticatedApiRequest,
} from "../../../server/route-helpers";

export const Route = createFileRoute("/api/collection/deck-presets/$presetId/reschedule")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        const presetId = params.presetId;
        if (!presetId) {
          return jsonNoStore({ error: "presetId is required." }, 400);
        }

        let body: { mode?: unknown; operationId?: unknown; baseRevision?: unknown };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        if (body.mode !== "memory_state" && body.mode !== "replay_history") {
          return jsonNoStore({ error: 'mode must be "memory_state" or "replay_history".' }, 400);
        }

        const result = gate.runtime.rescheduleDeckPresetCards(gate.session.user.id, {
          presetId,
          mode: body.mode as RescheduleMode,
          operationId: typeof body.operationId === "string" ? body.operationId : undefined,
          baseRevision: parseOptionalBaseRevision(body.baseRevision),
        });

        if (!result.ok) {
          return commandErrorResponse(result);
        }

        const overviewRes = gate.runtime.getCollectionOverview(gate.session.user.id);
        return jsonNoStore(
          {
            presetId,
            affectedCardIds: result.data.affectedCardIds,
            affectedCount: result.data.affectedCardIds.length,
            receipt: result.receipt,
            ...(overviewRes.ok ? { overview: overviewRes.data } : {}),
          },
          200,
        );
      },
    },
  },
});
