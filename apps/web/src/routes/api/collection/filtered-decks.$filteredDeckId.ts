import type { FilteredDeckCramDelays, FilteredDeckFilter } from "@openstudy/domain";
import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  parseOptionalBaseRevision,
  requireAuthenticatedApiRequest,
} from "../../../server/route-helpers";

export const Route = createFileRoute("/api/collection/filtered-decks/$filteredDeckId")({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        let body: {
          name?: unknown;
          filters?: unknown;
          reschedule?: unknown;
          cramDelays?: unknown;
          rebuildNow?: unknown;
          operationId?: unknown;
          baseRevision?: unknown;
        };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        const result = gate.runtime.updateFilteredDeck(gate.session.user.id, {
          filteredDeckId: params.filteredDeckId,
          ...(typeof body.name === "string" ? { name: body.name } : {}),
          ...(Array.isArray(body.filters) ? { filters: body.filters as FilteredDeckFilter[] } : {}),
          ...(typeof body.reschedule === "boolean" ? { reschedule: body.reschedule } : {}),
          ...(body.cramDelays && typeof body.cramDelays === "object"
            ? { cramDelays: body.cramDelays as FilteredDeckCramDelays }
            : {}),
          ...(typeof body.rebuildNow === "boolean" ? { rebuildNow: body.rebuildNow } : {}),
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

      DELETE: async ({ request, params }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        let body: { operationId?: unknown; baseRevision?: unknown } = {};
        try {
          const text = await request.text();
          if (text.trim().length > 0) {
            body = JSON.parse(text) as typeof body;
          }
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        const result = gate.runtime.deleteFilteredDeck(gate.session.user.id, {
          filteredDeckId: params.filteredDeckId,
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
            returnedCount: result.data.returnedCount,
            receipt: result.receipt,
            ...(overviewRes.ok ? { overview: overviewRes.data } : {}),
          },
          result.status,
        );
      },
    },
  },
});
