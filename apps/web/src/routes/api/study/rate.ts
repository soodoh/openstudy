import type { ReviewRating } from "@openstudy/domain";
import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  parseOptionalBaseRevision,
  requireAuthenticatedApiRequest,
} from "../../../server/route-helpers";
import { mediaViewerOf } from "../../../server/runtime-registry";

function isValidRating(value: unknown): value is ReviewRating {
  return value === 1 || value === 2 || value === 3 || value === 4;
}

export const Route = createFileRoute("/api/study/rate")({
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
          rating?: unknown;
          durationMs?: unknown;
          attemptId?: unknown;
          studyEarly?: unknown;
          operationId?: unknown;
          baseRevision?: unknown;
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
        if (!isValidRating(body.rating)) {
          return jsonNoStore({ error: "rating must be 1, 2, 3, or 4." }, 400);
        }
        if (typeof body.durationMs !== "number" || !Number.isFinite(body.durationMs)) {
          return jsonNoStore({ error: "durationMs must be a finite number." }, 400);
        }
        if (
          body.attemptId !== undefined &&
          body.attemptId !== null &&
          typeof body.attemptId !== "string"
        ) {
          return jsonNoStore({ error: "attemptId must be a string or null." }, 400);
        }

        const result = await gate.runtime.rateStudyCard(mediaViewerOf(gate.session), {
          deckId,
          filteredDeckId,
          cardId: body.cardId.trim(),
          rating: body.rating,
          durationMs: body.durationMs,
          attemptId: typeof body.attemptId === "string" ? body.attemptId : null,
          studyEarly: body.studyEarly === true,
          operationId: typeof body.operationId === "string" ? body.operationId : undefined,
          baseRevision: parseOptionalBaseRevision(body.baseRevision),
        });

        if (!result.ok) {
          return commandErrorResponse(result);
        }

        return jsonNoStore({ rate: result.data, receipt: result.receipt }, result.status);
      },
    },
  },
});
