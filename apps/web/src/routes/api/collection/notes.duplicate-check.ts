import { createFileRoute } from "@tanstack/react-router";
import { jsonNoStore, requireAuthenticatedApiRequest } from "../../../server/route-helpers";

export const Route = createFileRoute("/api/collection/notes/duplicate-check")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request);
        if (!gate.ok) {
          return gate.response;
        }

        const url = new URL(request.url);
        const noteTypeId = url.searchParams.get("noteTypeId") ?? "";
        const value = url.searchParams.get("value") ?? "";
        const excludeNoteId = url.searchParams.get("excludeNoteId")?.trim() || undefined;

        if (!noteTypeId) {
          return jsonNoStore({ error: "noteTypeId query parameter is required." }, 400);
        }

        const result = gate.runtime.checkNoteDuplicate(gate.session.user.id, {
          noteTypeId,
          sortFieldValue: value,
          excludeNoteId,
        });
        if (!result.ok) {
          return jsonNoStore({ error: result.error }, result.status);
        }

        return jsonNoStore({ duplicate: result.data }, 200);
      },
    },
  },
});
