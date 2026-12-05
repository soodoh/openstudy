import type { CardTemplateInput, NoteFieldDefinition } from "@openstudy/domain";
import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  requireAuthenticatedApiRequest,
} from "../../../server/route-helpers";

export const Route = createFileRoute("/api/collection/note-types/$noteTypeId")({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        const noteTypeId = params.noteTypeId;
        if (!noteTypeId) {
          return jsonNoStore({ error: "noteTypeId is required." }, 400);
        }

        let body: {
          name?: unknown;
          css?: unknown;
          fields?: unknown;
          cardTemplates?: unknown;
          confirmOrphanCards?: unknown;
          operationId?: unknown;
          baseRevision?: unknown;
        };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        if (body.fields !== undefined && !Array.isArray(body.fields)) {
          return jsonNoStore({ error: "fields must be an array." }, 400);
        }
        if (body.cardTemplates !== undefined && !Array.isArray(body.cardTemplates)) {
          return jsonNoStore({ error: "cardTemplates must be an array." }, 400);
        }

        const result = gate.runtime.updateNoteType(gate.session.user.id, {
          noteTypeId,
          name: typeof body.name === "string" ? body.name : undefined,
          css: typeof body.css === "string" ? body.css : undefined,
          fields: body.fields as readonly NoteFieldDefinition[] | undefined,
          cardTemplates: body.cardTemplates as readonly CardTemplateInput[] | undefined,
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

        const workspaceRes = gate.runtime.getNoteTypesWorkspace(gate.session.user.id);
        const overviewRes = gate.runtime.getCollectionOverview(gate.session.user.id);

        return jsonNoStore(
          {
            noteTypeId,
            receipt: result.receipt,
            ...(workspaceRes.ok ? { workspace: workspaceRes.data } : {}),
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

        const noteTypeId = params.noteTypeId;
        if (!noteTypeId) {
          return jsonNoStore({ error: "noteTypeId is required." }, 400);
        }

        let body: { operationId?: unknown; baseRevision?: unknown } = {};
        if (request.headers.get("content-type")?.includes("application/json")) {
          try {
            body = (await request.json()) as typeof body;
          } catch {
            return jsonNoStore({ error: "Invalid JSON payload." }, 400);
          }
        }

        const result = gate.runtime.deleteNoteType(gate.session.user.id, {
          noteTypeId,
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

        const workspaceRes = gate.runtime.getNoteTypesWorkspace(gate.session.user.id);
        const overviewRes = gate.runtime.getCollectionOverview(gate.session.user.id);
        return jsonNoStore(
          {
            noteTypeId,
            receipt: result.receipt,
            ...(workspaceRes.ok ? { workspace: workspaceRes.data } : {}),
            ...(overviewRes.ok ? { overview: overviewRes.data } : {}),
          },
          200,
        );
      },
    },
  },
});
