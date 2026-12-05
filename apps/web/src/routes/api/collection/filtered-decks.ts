import type { FilteredDeckCramDelays, FilteredDeckFilter } from "@openstudy/domain";
import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  parseOptionalBaseRevision,
  requireAuthenticatedApiRequest,
} from "../../../server/route-helpers";

export const Route = createFileRoute("/api/collection/filtered-decks")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        let body: {
          id?: unknown;
          name?: unknown;
          filters?: unknown;
          reschedule?: unknown;
          cramDelays?: unknown;
          buildNow?: unknown;
          operationId?: unknown;
          baseRevision?: unknown;
        };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        if (typeof body.name !== "string" || body.name.trim().length === 0) {
          return jsonNoStore({ error: "Filtered Deck name is required." }, 400);
        }
        if (!Array.isArray(body.filters) || body.filters.length < 1 || body.filters.length > 2) {
          return jsonNoStore({ error: "1 or 2 search filters are required." }, 400);
        }
        if (typeof body.reschedule !== "boolean") {
          return jsonNoStore({ error: "reschedule boolean is required." }, 400);
        }

        const result = gate.runtime.createFilteredDeck(gate.session.user.id, {
          id: typeof body.id === "string" ? body.id : undefined,
          name: body.name,
          filters: body.filters as FilteredDeckFilter[],
          reschedule: body.reschedule,
          cramDelays:
            body.cramDelays && typeof body.cramDelays === "object"
              ? (body.cramDelays as FilteredDeckCramDelays)
              : undefined,
          buildNow: typeof body.buildNow === "boolean" ? body.buildNow : true,
          operationId: typeof body.operationId === "string" ? body.operationId : undefined,
          baseRevision: parseOptionalBaseRevision(body.baseRevision),
        });

        if (!result.ok) {
          return commandErrorResponse(result);
        }

        const overviewRes = gate.runtime.getCollectionOverview(gate.session.user.id);
        return jsonNoStore(
          {
            filteredDeckId: result.data.filteredDeckId,
            pulledCount: result.data.pulledCount,
            receipt: result.receipt,
            ...(overviewRes.ok ? { overview: overviewRes.data } : {}),
          },
          result.status,
        );
      },
    },
  },
});
