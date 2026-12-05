import { createFileRoute } from "@tanstack/react-router";
import { readLastActiveStudyTargetFromCookieHeader } from "../../../lib/last-active-study";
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
        const lastDeckIdParam = url.searchParams.get("lastDeckId")?.trim();
        const studyEarlyParam = url.searchParams.get("studyEarly");
        const cardIdParam = url.searchParams.get("cardId")?.trim();

        const lastActiveTarget =
          lastDeckIdParam && lastDeckIdParam.length > 0
            ? ({ kind: "deck", deckId: lastDeckIdParam } as const)
            : readLastActiveStudyTargetFromCookieHeader(
                request.headers.get("cookie"),
                gate.session.user.id,
              );

        const result = await gate.runtime.getStudySession(gate.session.user.id, {
          deckId: deckIdParam && deckIdParam.length > 0 ? deckIdParam : undefined,
          lastActiveTarget,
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
