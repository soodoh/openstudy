import { createFileRoute } from "@tanstack/react-router";
import {
  jsonNoStore,
  parseStringArray,
  requireAuthenticatedApiRequest,
} from "../../../server/route-helpers";

function parseNullableStringMap(raw: unknown): Record<string, string | null> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const map: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value !== null && typeof value !== "string") {
      return null;
    }
    map[key] = value;
  }
  return map;
}

export const Route = createFileRoute("/api/collection/browser/change-note-type-preview")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        let body: {
          noteIds?: unknown;
          targetNoteTypeId?: unknown;
          fieldMapping?: unknown;
          templateMapping?: unknown;
        };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        const noteIds = parseStringArray(body.noteIds, "noteIds");
        if (noteIds instanceof Response) return noteIds;
        const targetNoteTypeId =
          typeof body.targetNoteTypeId === "string" ? body.targetNoteTypeId.trim() : "";
        const fieldMapping = parseNullableStringMap(body.fieldMapping);
        const templateMapping = parseNullableStringMap(body.templateMapping);

        if (
          !noteIds ||
          noteIds.length === 0 ||
          targetNoteTypeId.length === 0 ||
          !fieldMapping ||
          !templateMapping
        ) {
          return jsonNoStore(
            {
              error: "noteIds, targetNoteTypeId, fieldMapping, and templateMapping are required.",
            },
            400,
          );
        }

        const result = gate.runtime.previewBrowserChangeNoteType(gate.session.user.id, {
          noteIds,
          targetNoteTypeId,
          fieldMapping,
          templateMapping,
        });

        if (!result.ok) {
          return jsonNoStore({ error: result.error }, result.status);
        }

        return jsonNoStore({ preview: result.data }, 200);
      },
    },
  },
});
