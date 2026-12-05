import { createFileRoute } from "@tanstack/react-router";
import {
  jsonNoStore,
  parseStringArray,
  requireAuthenticatedApiRequest,
} from "../../../server/route-helpers";

export const Route = createFileRoute("/api/collection/browser/find-replace-preview")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        let body: {
          noteIds?: unknown;
          find?: unknown;
          replace?: unknown;
          fieldName?: unknown;
          useRegex?: unknown;
          caseSensitive?: unknown;
        };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        const noteIds = parseStringArray(body.noteIds, "noteIds");
        if (noteIds instanceof Response) return noteIds;
        if (!noteIds || noteIds.length === 0) {
          return jsonNoStore({ error: "noteIds must be a non-empty array." }, 400);
        }

        const find = typeof body.find === "string" ? body.find : "";
        const replace = typeof body.replace === "string" ? body.replace : "";
        const fieldName =
          body.fieldName === null || body.fieldName === undefined
            ? null
            : typeof body.fieldName === "string"
              ? body.fieldName
              : null;

        const result = gate.runtime.previewBrowserFindReplace(gate.session.user.id, {
          noteIds,
          find,
          replace,
          fieldName,
          useRegex: body.useRegex === true,
          caseSensitive: body.caseSensitive === true,
        });

        if (!result.ok) {
          return jsonNoStore({ error: result.error }, result.status);
        }

        return jsonNoStore({ preview: result.data }, 200);
      },
    },
  },
});
