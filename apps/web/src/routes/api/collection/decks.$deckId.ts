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
        // Every member is checked before anything is written: the patch is all or nothing.
        if (hasName && typeof body.name !== "string") {
          return jsonNoStore({ error: "name must be a string." }, 400);
        }
        if (hasParent && body.parentDeckId !== null && typeof body.parentDeckId !== "string") {
          return jsonNoStore({ error: "parentDeckId must be a string or null." }, 400);
        }
        if (hasPreset && typeof body.presetId !== "string") {
          return jsonNoStore({ error: "presetId must be a string." }, 400);
        }
        if (hasOverrides && (!body.overrides || typeof body.overrides !== "object")) {
          return jsonNoStore({ error: "overrides must be an object." }, 400);
        }

        const result = gate.collection.patchDeck({
          deckId,
          ...(hasName ? { name: body.name as string } : {}),
          ...(hasParent ? { parentDeckId: body.parentDeckId as string | null } : {}),
          ...(hasPreset ? { presetId: body.presetId as string } : {}),
          ...(hasOverrides ? { overrides: body.overrides as DeckOverrides } : {}),
          operationId: typeof body.operationId === "string" ? body.operationId : undefined,
          baseRevision: parseOptionalBaseRevision(body.baseRevision),
        });
        if (!result.ok) {
          return commandErrorResponse(result);
        }

        const overviewRes = gate.collection.getCollectionOverview();
        return jsonNoStore(
          {
            deckId,
            receipt: result.receipt,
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

        const result = gate.collection.trashDeck({
          deckId,
          operationId: typeof body.operationId === "string" ? body.operationId : undefined,
          baseRevision: parseOptionalBaseRevision(body.baseRevision),
        });

        if (!result.ok) {
          return commandErrorResponse(result);
        }

        const overviewRes = gate.collection.getCollectionOverview();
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
