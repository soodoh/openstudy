import type { CardTemplateInput, NoteFieldDefinition, NoteTypeKind } from "@openstudy/domain";
import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  parseOptionalBaseRevision,
  requireAuthenticatedApiRequest,
} from "../../../server/route-helpers";
import { mediaViewerOf } from "../../../server/runtime-registry";

export const Route = createFileRoute("/api/collection/note-types")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request);
        if (!gate.ok) {
          return gate.response;
        }

        const result = gate.runtime.getNoteTypesOverview(mediaViewerOf(gate.session));
        if (!result.ok) {
          return jsonNoStore({ error: result.error }, result.status);
        }

        return jsonNoStore({ overview: result.data }, 200);
      },

      POST: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        let body: {
          id?: unknown;
          name?: unknown;
          kind?: unknown;
          css?: unknown;
          fields?: unknown;
          cardTemplates?: unknown;
          operationId?: unknown;
          baseRevision?: unknown;
        };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        if (typeof body.name !== "string" || body.name.trim().length === 0) {
          return jsonNoStore({ error: "name is required." }, 400);
        }
        if (typeof body.kind !== "string") {
          return jsonNoStore({ error: "kind is required." }, 400);
        }
        if (typeof body.css !== "string") {
          return jsonNoStore({ error: "css must be a string." }, 400);
        }
        if (!Array.isArray(body.fields)) {
          return jsonNoStore({ error: "fields must be an array." }, 400);
        }
        if (!Array.isArray(body.cardTemplates)) {
          return jsonNoStore({ error: "cardTemplates must be an array." }, 400);
        }

        const result = gate.runtime.createNoteType(gate.session.user.id, {
          id: typeof body.id === "string" ? body.id : undefined,
          name: body.name,
          kind: body.kind as NoteTypeKind,
          css: body.css,
          fields: body.fields as readonly NoteFieldDefinition[],
          cardTemplates: body.cardTemplates as readonly CardTemplateInput[],
          operationId: typeof body.operationId === "string" ? body.operationId : undefined,
          baseRevision: parseOptionalBaseRevision(body.baseRevision),
        });

        if (!result.ok) {
          return commandErrorResponse(result);
        }

        const noteTypesOverviewRes = gate.runtime.getNoteTypesOverview(mediaViewerOf(gate.session));
        const overviewRes = gate.runtime.getCollectionOverview(gate.session.user.id);

        return jsonNoStore(
          {
            noteTypeId: result.data.noteTypeId,
            receipt: result.receipt,
            ...(noteTypesOverviewRes.ok ? { noteTypesOverview: noteTypesOverviewRes.data } : {}),
            ...(overviewRes.ok ? { overview: overviewRes.data } : {}),
          },
          result.status,
        );
      },
    },
  },
});
