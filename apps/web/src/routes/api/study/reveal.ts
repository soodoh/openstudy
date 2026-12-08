import { createFileRoute } from "@tanstack/react-router";
import { jsonNoStore, requireAuthenticatedApiRequest } from "../../../server/route-helpers";
import { mediaViewerOf } from "../../../server/runtime-registry";

export const Route = createFileRoute("/api/study/reveal")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        let body: {
          deckId?: unknown;
          filteredDeckId?: unknown;
          cardId?: unknown;
          seed?: unknown;
          submittedAnswer?: unknown;
          refreshOnly?: unknown;
          existingAttemptId?: unknown;
          operationId?: unknown;
        };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        const deckId =
          typeof body.deckId === "string" && body.deckId.trim().length > 0
            ? body.deckId.trim()
            : undefined;
        const filteredDeckId =
          typeof body.filteredDeckId === "string" && body.filteredDeckId.trim().length > 0
            ? body.filteredDeckId.trim()
            : undefined;
        if (!deckId && !filteredDeckId) {
          return jsonNoStore({ error: "deckId or filteredDeckId is required." }, 400);
        }
        if (typeof body.cardId !== "string" || body.cardId.trim().length === 0) {
          return jsonNoStore({ error: "cardId is required." }, 400);
        }
        if (body.submittedAnswer !== undefined && typeof body.submittedAnswer !== "string") {
          return jsonNoStore({ error: "submittedAnswer must be a string." }, 400);
        }

        const result = await gate.runtime.revealStudyCard(mediaViewerOf(gate.session), {
          deckId,
          filteredDeckId,
          cardId: body.cardId.trim(),
          seed: typeof body.seed === "string" ? body.seed : undefined,
          submittedAnswer:
            typeof body.submittedAnswer === "string" ? body.submittedAnswer : undefined,
          refreshOnly: body.refreshOnly === true,
          existingAttemptId:
            typeof body.existingAttemptId === "string" ? body.existingAttemptId : null,
          operationId: typeof body.operationId === "string" ? body.operationId : undefined,
        });

        if (!result.ok) {
          return jsonNoStore({ error: result.error }, result.status);
        }

        return jsonNoStore({ reveal: result.data }, 200);
      },
    },
  },
});
