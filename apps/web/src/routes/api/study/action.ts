import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  parseOptionalBaseRevision,
  requireAuthenticatedApiRequest,
} from "../../../server/route-helpers";
import type { StudyCardActionKind } from "../../../server/runtime-registry";

const VALID_ACTIONS = new Set<StudyCardActionKind>([
  "bury_card",
  "bury_note",
  "suspend_card",
  "suspend_note",
  "trash_note",
]);

function isValidAction(value: unknown): value is StudyCardActionKind {
  return typeof value === "string" && VALID_ACTIONS.has(value as StudyCardActionKind);
}

export const Route = createFileRoute("/api/study/action")({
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
          action?: unknown;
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
        if (!isValidAction(body.action)) {
          return jsonNoStore(
            {
              error:
                "action must be bury_card, bury_note, suspend_card, suspend_note, or trash_note.",
            },
            400,
          );
        }

        const result = await gate.runtime.applyStudyCardAction(gate.session.user.id, {
          deckId,
          filteredDeckId,
          cardId: body.cardId.trim(),
          action: body.action,
          studyEarly: body.studyEarly === true,
          operationId: typeof body.operationId === "string" ? body.operationId : undefined,
          baseRevision: parseOptionalBaseRevision(body.baseRevision),
        });

        if (!result.ok) {
          return commandErrorResponse(result);
        }

        return jsonNoStore({ result: result.data, receipt: result.receipt }, result.status);
      },
    },
  },
});
