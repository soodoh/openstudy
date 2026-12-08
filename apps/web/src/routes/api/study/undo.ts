import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  parseOptionalBaseRevision,
  requireAuthenticatedApiRequest,
} from "../../../server/route-helpers";
import type { StudyUndoEntry } from "../../../server/runtime-registry";
import { mediaViewerOf } from "../../../server/runtime-registry";

function isStudyUndoEntry(value: unknown): value is StudyUndoEntry {
  if (!value || typeof value !== "object") {
    return false;
  }
  const obj = value as Record<string, unknown>;
  if (
    typeof obj.id !== "string" ||
    typeof obj.label !== "string" ||
    typeof obj.cardId !== "string" ||
    !obj.action ||
    typeof obj.action !== "object"
  ) {
    return false;
  }
  const action = obj.action as Record<string, unknown>;
  if (action.kind === "review") {
    return typeof action.reviewId === "string" && action.reviewId.length > 0;
  }
  if (action.kind === "scheduling_restore") {
    return Array.isArray(action.snapshots) && action.snapshots.length > 0;
  }
  if (action.kind === "note_restore") {
    return typeof action.noteId === "string" && action.noteId.length > 0;
  }
  return false;
}

export const Route = createFileRoute("/api/study/undo")({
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
          entry?: unknown;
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
        if (!isStudyUndoEntry(body.entry)) {
          return jsonNoStore({ error: "Valid undo entry is required." }, 400);
        }

        const result = await gate.runtime.undoStudyAction(mediaViewerOf(gate.session), {
          deckId,
          filteredDeckId,
          entry: body.entry,
          studyEarly: body.studyEarly === true,
          operationId: typeof body.operationId === "string" ? body.operationId : undefined,
          baseRevision: parseOptionalBaseRevision(body.baseRevision),
        });

        if (!result.ok) {
          return commandErrorResponse(result);
        }

        return jsonNoStore({ undo: result.data, receipt: result.receipt }, result.status);
      },
    },
  },
});
