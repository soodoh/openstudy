import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  parseOptionalBaseRevision,
  requireAuthenticatedApiRequest,
} from "../../../server/route-helpers";

export const Route = createFileRoute("/api/collection/decks/$deckId/unbury")({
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

        let body: { operationId?: unknown; baseRevision?: unknown } = {};
        if (request.headers.get("content-type")?.includes("application/json")) {
          try {
            body = (await request.json()) as typeof body;
          } catch {
            return jsonNoStore({ error: "Invalid JSON payload." }, 400);
          }
        }

        const result = gate.runtime.unburyDeck(gate.session.user.id, {
          deckId,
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
            unburiedCardIds: result.data.unburiedCardIds,
            receipt: result.receipt,
            ...(overviewRes.ok ? { overview: overviewRes.data } : {}),
          },
          result.status,
        );
      },
    },
  },
});
