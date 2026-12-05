import type { FilteredDeckFilter } from "@openstudy/domain";
import { createFileRoute } from "@tanstack/react-router";
import { jsonNoStore, requireAuthenticatedApiRequest } from "../../../server/route-helpers";

export const Route = createFileRoute("/api/collection/filtered-decks/preview")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        let body: {
          filters?: unknown;
          excludeFilteredDeckId?: unknown;
        };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        if (!Array.isArray(body.filters) || body.filters.length < 1 || body.filters.length > 2) {
          return jsonNoStore({ error: "1 or 2 search filters are required." }, 400);
        }

        const result = gate.runtime.previewFilteredDeck(gate.session.user.id, {
          filters: body.filters as FilteredDeckFilter[],
          excludeFilteredDeckId:
            typeof body.excludeFilteredDeckId === "string" &&
            body.excludeFilteredDeckId.trim().length > 0
              ? body.excludeFilteredDeckId.trim()
              : null,
        });

        if (!result.ok) {
          return jsonNoStore({ error: result.error }, result.status);
        }

        return jsonNoStore({ preview: result.data }, 200);
      },
    },
  },
});
