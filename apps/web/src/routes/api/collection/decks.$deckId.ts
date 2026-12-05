import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  requireAuthenticatedApiRequest,
} from "../../../server/route-helpers";

export const Route = createFileRoute("/api/collection/decks/$deckId")({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        const deckId = params.deckId;
        if (!deckId) {
          return jsonNoStore({ error: "deckId is required." }, 400);
        }

        let body: {
          name?: unknown;
          parentDeckId?: unknown;
          operationId?: unknown;
          baseRevision?: unknown;
        };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        const hasName = body.name !== undefined;
        const hasParent = Object.hasOwn(body, "parentDeckId");
        if (!hasName && !hasParent) {
          return jsonNoStore({ error: "Provide name (rename) and/or parentDeckId (move)." }, 400);
        }

        const baseRevision =
          typeof body.baseRevision === "number"
            ? body.baseRevision
            : body.baseRevision === null
              ? null
              : undefined;
        const operationId = typeof body.operationId === "string" ? body.operationId : undefined;

        let lastReceipt: unknown = null;
        let nextBaseRevision = baseRevision;

        if (hasName) {
          if (typeof body.name !== "string") {
            return jsonNoStore({ error: "name must be a string." }, 400);
          }
          const renameRes = gate.runtime.renameDeck(gate.session.user.id, {
            deckId,
            name: body.name,
            operationId: hasParent && operationId ? `${operationId}:rename` : operationId,
            baseRevision: nextBaseRevision,
          });
          if (!renameRes.ok) {
            return commandErrorResponse(renameRes);
          }
          lastReceipt = renameRes.receipt;
          if (nextBaseRevision !== undefined && nextBaseRevision !== null) {
            nextBaseRevision = renameRes.receipt.resultingRevision;
          }
        }

        if (hasParent) {
          if (body.parentDeckId !== null && typeof body.parentDeckId !== "string") {
            return jsonNoStore({ error: "parentDeckId must be a string or null." }, 400);
          }
          const moveRes = gate.runtime.moveDeck(gate.session.user.id, {
            deckId,
            parentDeckId: body.parentDeckId,
            operationId: hasName && operationId ? `${operationId}:move` : operationId,
            baseRevision: nextBaseRevision,
          });
          if (!moveRes.ok) {
            return commandErrorResponse(moveRes);
          }
          lastReceipt = moveRes.receipt;
        }

        const overviewRes = gate.runtime.getCollectionOverview(gate.session.user.id);
        return jsonNoStore(
          {
            deckId,
            receipt: lastReceipt,
            ...(overviewRes.ok ? { overview: overviewRes.data } : {}),
          },
          200,
        );
      },

      DELETE: async ({ request, params }) => {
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

        const result = gate.runtime.trashDeck(gate.session.user.id, {
          deckId,
          operationId: typeof body.operationId === "string" ? body.operationId : undefined,
          baseRevision:
            typeof body.baseRevision === "number"
              ? body.baseRevision
              : body.baseRevision === null
                ? null
                : undefined,
        });

        if (!result.ok) {
          return commandErrorResponse(result);
        }

        const overviewRes = gate.runtime.getCollectionOverview(gate.session.user.id);
        return jsonNoStore(
          {
            deckId,
            receipt: result.receipt,
            ...(overviewRes.ok ? { overview: overviewRes.data } : {}),
          },
          200,
        );
      },
    },
  },
});
