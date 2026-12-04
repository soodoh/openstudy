import { createFileRoute } from "@tanstack/react-router";
import { jsonNoStore, requireAuthenticatedApiRequest } from "../../../server/route-helpers";

export const Route = createFileRoute("/api/study/cards/$cardId/info")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const gate = await requireAuthenticatedApiRequest(request);
        if (!gate.ok) {
          return gate.response;
        }

        const cardId = params.cardId?.trim();
        if (!cardId) {
          return jsonNoStore({ error: "cardId is required." }, 400);
        }

        const result = gate.runtime.getStudyCardInfo(gate.session.user.id, cardId);
        if (!result.ok) {
          return jsonNoStore({ error: result.error }, result.status);
        }

        return jsonNoStore({ cardInfo: result.data }, 200);
      },
    },
  },
});
