import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  parseOptionalBaseRevision,
  requireAuthenticatedApiRequest,
} from "../../../server/route-helpers";

export const Route = createFileRoute("/api/collection/decks/$deckId/apply-preset")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        const deckId = params.deckId;
        if (!deckId) {
          return jsonNoStore({ error: "deckId is required." }, 400);
        }

        let body: { presetId?: unknown; operationId?: unknown; baseRevision?: unknown };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        if (typeof body.presetId !== "string" || body.presetId.trim().length === 0) {
          return jsonNoStore({ error: "presetId is required." }, 400);
        }

        const result = gate.runtime.applyPresetToSubdecks(gate.session.user.id, {
          deckId,
          presetId: body.presetId,
          operationId: typeof body.operationId === "string" ? body.operationId : undefined,
          baseRevision: parseOptionalBaseRevision(body.baseRevision),
        });

        if (!result.ok) {
          return commandErrorResponse(result);
        }

        const overviewRes = gate.runtime.getCollectionOverview(gate.session.user.id);
        return jsonNoStore(
          {
            deckId,
            updatedDeckIds: result.data.updatedDeckIds,
            receipt: result.receipt,
            ...(overviewRes.ok ? { overview: overviewRes.data } : {}),
          },
          200,
        );
      },
    },
  },
});
