import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  parseOptionalBaseRevision,
  requireAuthenticatedApiRequest,
} from "../../../server/route-helpers";
import type { StudyCardActionKind } from "../../../server/runtime-registry";
import { mediaViewerOf } from "../../../server/runtime-registry";

const VALID_ACTIONS = new Set<StudyCardActionKind>([
  "bury_card",
  "bury_note",
  "suspend_card",
  "suspend_note",
  "set_due_date",
  "reset_card",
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
          setDueDate?: unknown;
          resetCard?: unknown;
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
                "action must be bury_card, bury_note, suspend_card, suspend_note, set_due_date, reset_card, or trash_note.",
            },
            400,
          );
        }

        let parsedSetDueDate:
          | {
              readonly minOffsetDays: number;
              readonly maxOffsetDays: number;
              readonly updateInterval: boolean;
            }
          | undefined;
        if (body.action === "set_due_date") {
          const raw = body.setDueDate as
            | { minOffsetDays?: unknown; maxOffsetDays?: unknown; updateInterval?: unknown }
            | undefined;
          if (
            !raw ||
            typeof raw !== "object" ||
            typeof raw.minOffsetDays !== "number" ||
            typeof raw.maxOffsetDays !== "number" ||
            !Number.isInteger(raw.minOffsetDays) ||
            !Number.isInteger(raw.maxOffsetDays) ||
            raw.minOffsetDays < 0 ||
            raw.maxOffsetDays < raw.minOffsetDays
          ) {
            return jsonNoStore(
              {
                error:
                  "setDueDate requires valid non-negative integers minOffsetDays <= maxOffsetDays.",
              },
              400,
            );
          }
          parsedSetDueDate = {
            minOffsetDays: raw.minOffsetDays,
            maxOffsetDays: raw.maxOffsetDays,
            updateInterval: raw.updateInterval === true,
          };
        }

        let parsedResetCard:
          | { readonly restoreNewPosition: boolean; readonly resetCounts: boolean }
          | undefined;
        if (body.action === "reset_card") {
          const raw = body.resetCard as
            | { restoreNewPosition?: unknown; resetCounts?: unknown }
            | undefined;
          parsedResetCard = {
            restoreNewPosition: raw?.restoreNewPosition !== false,
            resetCounts: raw?.resetCounts === true,
          };
        }

        const result = await gate.runtime.applyStudyCardAction(mediaViewerOf(gate.session), {
          deckId,
          filteredDeckId,
          cardId: body.cardId.trim(),
          action: body.action,
          ...(parsedSetDueDate ? { setDueDate: parsedSetDueDate } : {}),
          ...(parsedResetCard ? { resetCard: parsedResetCard } : {}),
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
