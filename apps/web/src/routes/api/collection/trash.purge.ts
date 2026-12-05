import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  parseOptionalBaseRevision,
  parseStringArray,
  requireAuthenticatedApiRequest,
} from "../../../server/route-helpers";

export const Route = createFileRoute("/api/collection/trash/purge")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        let body: {
          emptyAll?: unknown;
          deckIds?: unknown;
          noteIds?: unknown;
          cardIds?: unknown;
          operationId?: unknown;
          baseRevision?: unknown;
        };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        const operationId = typeof body.operationId === "string" ? body.operationId : undefined;
        const baseRevision = parseOptionalBaseRevision(body.baseRevision);

        let result: ReturnType<typeof gate.runtime.purgeTrashItems>;
        if (body.emptyAll === true) {
          result = gate.runtime.emptyTrash(gate.session.user.id, {
            operationId,
            baseRevision,
          });
        } else {
          const deckIds = parseStringArray(body.deckIds, "deckIds");
          if (deckIds instanceof Response) return deckIds;
          const noteIds = parseStringArray(body.noteIds, "noteIds");
          if (noteIds instanceof Response) return noteIds;
          const cardIds = parseStringArray(body.cardIds, "cardIds");
          if (cardIds instanceof Response) return cardIds;

          result = gate.runtime.purgeTrashItems(gate.session.user.id, {
            deckIds,
            noteIds,
            cardIds,
            operationId,
            baseRevision,
          });
        }

        if (!result.ok) {
          return commandErrorResponse(result);
        }

        const trashRes = gate.runtime.getCollectionTrash(gate.session.user.id);
        const overviewRes = gate.runtime.getCollectionOverview(gate.session.user.id);

        return jsonNoStore(
          {
            purgedIds: result.data.purgedIds,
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
