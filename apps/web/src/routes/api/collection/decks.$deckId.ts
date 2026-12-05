import type { DeckOverrides } from "@openstudy/domain";
import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  parseOptionalBaseRevision,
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
          presetId?: unknown;
          overrides?: unknown;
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
        const hasPreset = body.presetId !== undefined;
        const hasOverrides = body.overrides !== undefined;
        if (!hasName && !hasParent && !hasPreset && !hasOverrides) {
          return jsonNoStore(
            { error: "Provide name, parentDeckId, presetId, and/or overrides." },
            400,
          );
        }

        const baseRevision = parseOptionalBaseRevision(body.baseRevision);
        const operationId = typeof body.operationId === "string" ? body.operationId : undefined;
        const stepCount = Number(hasName) + Number(hasParent) + Number(hasPreset || hasOverrides);

        let lastReceipt: unknown = null;
        let nextBaseRevision = baseRevision;

        if (hasName) {
          if (typeof body.name !== "string") {
            return jsonNoStore({ error: "name must be a string." }, 400);
          }
          const renameRes = gate.runtime.renameDeck(gate.session.user.id, {
            deckId,
            name: body.name,
            operationId: stepCount > 1 && operationId ? `${operationId}:rename` : operationId,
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
            operationId: stepCount > 1 && operationId ? `${operationId}:move` : operationId,
            baseRevision: nextBaseRevision,
          });
          if (!moveRes.ok) {
            return commandErrorResponse(moveRes);
          }
          lastReceipt = moveRes.receipt;
          if (nextBaseRevision !== undefined && nextBaseRevision !== null) {
            nextBaseRevision = moveRes.receipt.resultingRevision;
          }
        }

        if (hasPreset || hasOverrides) {
          if (hasPreset && typeof body.presetId !== "string") {
            return jsonNoStore({ error: "presetId must be a string." }, 400);
          }
          if (hasOverrides && (!body.overrides || typeof body.overrides !== "object")) {
            return jsonNoStore({ error: "overrides must be an object." }, 400);
          }
          const updateRes = gate.runtime.updateDeckSettings(gate.session.user.id, {
            deckId,
            ...(hasPreset ? { presetId: body.presetId as string } : {}),
            ...(hasOverrides ? { overrides: body.overrides as DeckOverrides } : {}),
            operationId: stepCount > 1 && operationId ? `${operationId}:update` : operationId,
            baseRevision: nextBaseRevision,
          });
          if (!updateRes.ok) {
            return commandErrorResponse(updateRes);
          }
          lastReceipt = updateRes.receipt;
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
          baseRevision: parseOptionalBaseRevision(body.baseRevision),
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
