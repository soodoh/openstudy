import { createFileRoute } from "@tanstack/react-router";
import { jsonNoStore, requireAuthenticatedApiRequest } from "../../../server/route-helpers";

export const Route = createFileRoute("/api/collection/decks")({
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
          parentDeckId?: unknown;
          presetId?: unknown;
          operationId?: unknown;
          baseRevision?: unknown;
        };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        if (typeof body.name !== "string") {
          return jsonNoStore({ error: "Deck name is required." }, 400);
        }

        if (
          body.parentDeckId !== undefined &&
          body.parentDeckId !== null &&
          typeof body.parentDeckId !== "string"
        ) {
          return jsonNoStore({ error: "parentDeckId must be a string or null." }, 400);
        }

        const result = gate.runtime.createDeck(gate.session.user.id, {
          id: typeof body.id === "string" ? body.id : undefined,
          name: body.name,
          parentDeckId:
            body.parentDeckId === undefined || body.parentDeckId === null
              ? null
              : body.parentDeckId,
          presetId: typeof body.presetId === "string" ? body.presetId : undefined,
          operationId: typeof body.operationId === "string" ? body.operationId : undefined,
          baseRevision:
            typeof body.baseRevision === "number"
              ? body.baseRevision
              : body.baseRevision === null
                ? null
                : undefined,
        });

        if (!result.ok) {
          return jsonNoStore(
            {
              error: result.error,
              code: result.code,
              ...(result.currentRevision !== undefined
                ? { currentRevision: result.currentRevision }
                : {}),
            },
            result.status,
          );
        }

        const overviewRes = gate.runtime.getCollectionOverview(gate.session.user.id);
        return jsonNoStore(
          {
            deckId: result.data.deckId,
            receipt: result.receipt,
            ...(overviewRes.ok ? { overview: overviewRes.data } : {}),
          },
          result.status,
        );
      },
    },
  },
});
