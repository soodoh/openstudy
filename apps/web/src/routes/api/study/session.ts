import { createFileRoute } from "@tanstack/react-router";
import { jsonNoStore, requireAuthenticatedApiRequest } from "../../../server/route-helpers";

export const Route = createFileRoute("/api/study/session")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request);
        if (!gate.ok) {
          return gate.response;
        }

        const url = new URL(request.url);
        const deckIdParam = url.searchParams.get("deckId")?.trim();
        const studyEarlyParam = url.searchParams.get("studyEarly");
        const cardIdParam = url.searchParams.get("cardId")?.trim();

        const result = await gate.runtime.getStudySession(gate.session.user.id, {
          deckId: deckIdParam && deckIdParam.length > 0 ? deckIdParam : undefined,
          studyEarly: studyEarlyParam === "1" || studyEarlyParam === "true",
          preferredCardId: cardIdParam && cardIdParam.length > 0 ? cardIdParam : undefined,
        });

        if (!result.ok) {
          return jsonNoStore({ error: result.error }, result.status);
        }

        return jsonNoStore({ session: result.data }, 200);
      },
    },
  },
});
