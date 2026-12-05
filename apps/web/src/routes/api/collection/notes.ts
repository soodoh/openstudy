import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  parseOptionalBaseRevision,
  parseStringArray,
  requireAuthenticatedApiRequest,
} from "../../../server/route-helpers";

export const Route = createFileRoute("/api/collection/notes")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        let body: {
          id?: unknown;
          noteTypeId?: unknown;
          deckId?: unknown;
          fields?: unknown;
          tags?: unknown;
          operationId?: unknown;
          baseRevision?: unknown;
        };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        if (typeof body.noteTypeId !== "string" || body.noteTypeId.trim().length === 0) {
          return jsonNoStore({ error: "noteTypeId is required." }, 400);
        }
        if (typeof body.deckId !== "string" || body.deckId.trim().length === 0) {
          return jsonNoStore({ error: "deckId is required." }, 400);
        }
        if (!body.fields || typeof body.fields !== "object" || Array.isArray(body.fields)) {
          return jsonNoStore({ error: "fields object is required." }, 400);
        }

        const fields: Record<string, string> = {};
        for (const [key, value] of Object.entries(body.fields as Record<string, unknown>)) {
          if (typeof value !== "string") {
            return jsonNoStore({ error: `Field "${key}" must be a string.` }, 400);
          }
          fields[key] = value;
        }

        const parsedTags = parseStringArray(body.tags, "tags");
        if (parsedTags instanceof Response) return parsedTags;
        const tags = parsedTags ?? [];

        const result = await gate.runtime.createStandardNote(gate.session.user.id, {
          id: typeof body.id === "string" ? body.id : undefined,
          noteTypeId: body.noteTypeId,
          deckId: body.deckId,
          fields,
          tags,
          operationId: typeof body.operationId === "string" ? body.operationId : undefined,
          baseRevision: parseOptionalBaseRevision(body.baseRevision),
        });

        if (!result.ok) {
          return commandErrorResponse(result);
        }

        const overviewRes = gate.runtime.getCollectionOverview(gate.session.user.id);
        return jsonNoStore(
          {
            note: result.data,
            receipt: result.receipt,
            ...(overviewRes.ok ? { overview: overviewRes.data } : {}),
          },
          result.status,
        );
      },
    },
  },
});
