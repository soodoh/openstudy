import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  requireAuthenticatedApiRequest,
} from "../../../server/route-helpers";

function parseStringArray(value: unknown, fieldName: string): string[] | Response | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
    return jsonNoStore({ error: `${fieldName} must be an array of strings.` }, 400);
  }
  return value;
}

export const Route = createFileRoute("/api/collection/trash/restore")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        let body: {
          deckIds?: unknown;
          noteIds?: unknown;
          cardIds?: unknown;
          targetDeckId?: unknown;
          operationId?: unknown;
          baseRevision?: unknown;
        };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        const deckIds = parseStringArray(body.deckIds, "deckIds");
        if (deckIds instanceof Response) return deckIds;
        const noteIds = parseStringArray(body.noteIds, "noteIds");
        if (noteIds instanceof Response) return noteIds;
        const cardIds = parseStringArray(body.cardIds, "cardIds");
        if (cardIds instanceof Response) return cardIds;

        if (body.targetDeckId !== undefined && typeof body.targetDeckId !== "string") {
          return jsonNoStore({ error: "targetDeckId must be a string." }, 400);
        }

        const result = gate.runtime.restoreTrashItems(gate.session.user.id, {
          deckIds,
          noteIds,
          cardIds,
          targetDeckId: typeof body.targetDeckId === "string" ? body.targetDeckId : undefined,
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

        const trashRes = gate.runtime.getCollectionTrash(gate.session.user.id);
        const overviewRes = gate.runtime.getCollectionOverview(gate.session.user.id);

        return jsonNoStore(
          {
            restoredIds: result.data.restoredIds,
            receipt: result.receipt,
            ...(trashRes.ok ? { trash: trashRes.data } : {}),
            ...(overviewRes.ok ? { overview: overviewRes.data } : {}),
          },
          200,
        );
      },
    },
  },
});
