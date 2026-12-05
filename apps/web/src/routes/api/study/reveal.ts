import { createFileRoute } from "@tanstack/react-router";
import { jsonNoStore, requireAuthenticatedApiRequest } from "../../../server/route-helpers";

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

        if (typeof body.deckId !== "string" || body.deckId.trim().length === 0) {
          return jsonNoStore({ error: "deckId is required." }, 400);
        }
        if (typeof body.cardId !== "string" || body.cardId.trim().length === 0) {
          return jsonNoStore({ error: "cardId is required." }, 400);
        }
        if (body.submittedAnswer !== undefined && typeof body.submittedAnswer !== "string") {
          return jsonNoStore({ error: "submittedAnswer must be a string." }, 400);
        }

        const result = await gate.runtime.revealStudyCard(gate.session.user.id, {
          deckId: body.deckId.trim(),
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
