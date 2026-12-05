import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  requireAuthenticatedApiRequest,
} from "../../../server/route-helpers";

export const Route = createFileRoute("/api/collection/notes/$noteId")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const gate = await requireAuthenticatedApiRequest(request);
        if (!gate.ok) {
          return gate.response;
        }

        const noteId = params.noteId;
        if (!noteId) {
          return jsonNoStore({ error: "noteId is required." }, 400);
        }

        const result = gate.runtime.getNoteDetail(gate.session.user.id, noteId);
        if (!result.ok) {
          return jsonNoStore({ error: result.error }, result.status);
        }

        return jsonNoStore({ noteDetail: result.data }, 200);
      },

      PATCH: async ({ request, params }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        const noteId = params.noteId;
        if (!noteId) {
          return jsonNoStore({ error: "noteId is required." }, 400);
        }

        let body: {
          fields?: unknown;
          tags?: unknown;
          defaultDeckId?: unknown;
          confirmOrphanCards?: unknown;
          operationId?: unknown;
          baseRevision?: unknown;
        };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        let fields: Record<string, string> | undefined;
        if (body.fields !== undefined) {
          if (!body.fields || typeof body.fields !== "object" || Array.isArray(body.fields)) {
            return jsonNoStore({ error: "fields must be an object." }, 400);
          }
          fields = {};
          for (const [key, value] of Object.entries(body.fields as Record<string, unknown>)) {
            if (typeof value !== "string") {
              return jsonNoStore({ error: `Field "${key}" must be a string.` }, 400);
            }
            fields[key] = value;
          }
        }

        let tags: string[] | undefined;
        if (body.tags !== undefined) {
          if (!Array.isArray(body.tags) || !body.tags.every((item) => typeof item === "string")) {
            return jsonNoStore({ error: "tags must be an array of strings." }, 400);
          }
          tags = body.tags;
        }

        const result = gate.runtime.updateNote(gate.session.user.id, {
          noteId,
          fields,
          tags,
          defaultDeckId: typeof body.defaultDeckId === "string" ? body.defaultDeckId : undefined,
          confirmOrphanCards: body.confirmOrphanCards === true,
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

        const detailRes = gate.runtime.getNoteDetail(gate.session.user.id, noteId);
        const trashRes = gate.runtime.getCollectionTrash(gate.session.user.id);
        const overviewRes = gate.runtime.getCollectionOverview(gate.session.user.id);

        return jsonNoStore(
          {
            noteId,
            receipt: result.receipt,
            ...(detailRes.ok ? { noteDetail: detailRes.data } : {}),
            ...(trashRes.ok ? { trash: trashRes.data } : {}),
            ...(overviewRes.ok ? { overview: overviewRes.data } : {}),
          },
          200,
        );
      },

      DELETE: async ({ request, params }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        const noteId = params.noteId;
        if (!noteId) {
          return jsonNoStore({ error: "noteId is required." }, 400);
        }

        let body: { operationId?: unknown; baseRevision?: unknown } = {};
        if (request.headers.get("content-type")?.includes("application/json")) {
          try {
            body = (await request.json()) as typeof body;
          } catch {
            return jsonNoStore({ error: "Invalid JSON payload." }, 400);
          }
        }

        const result = gate.runtime.trashNote(gate.session.user.id, {
          noteId,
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

        const overviewRes = gate.runtime.getCollectionOverview(gate.session.user.id);
        return jsonNoStore(
          {
            noteId,
            receipt: result.receipt,
            ...(overviewRes.ok ? { overview: overviewRes.data } : {}),
          },
          200,
        );
      },
    },
  },
});
