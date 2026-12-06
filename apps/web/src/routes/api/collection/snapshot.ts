import { OFFLINE_NOTE_EDIT_HEADER } from "@openstudy/domain";
import { createFileRoute } from "@tanstack/react-router";
import { jsonNoStore, requireAuthenticatedApiRequest } from "../../../server/route-helpers";

export const Route = createFileRoute("/api/collection/snapshot")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) return gate.response;
        const result = gate.runtime.getCollectionSnapshot(gate.session.user.id);
        if (!result.ok) return jsonNoStore({ error: result.error }, result.status);
        const response = jsonNoStore(result.data, 200);
        if (gate.runtime.allowsOfflineNoteEdits())
          response.headers.set(OFFLINE_NOTE_EDIT_HEADER, "1");
        return response;
      },
      POST: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) return gate.response;
        let input: unknown;
        try {
          input = await request.json();
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }
        const result = gate.runtime.reseedCollection(gate.session.user.id, input);
        if (!result.ok) return jsonNoStore({ error: result.error }, result.status);
        const response = jsonNoStore(result.data, 200);
        if (gate.runtime.allowsOfflineNoteEdits())
          response.headers.set(OFFLINE_NOTE_EDIT_HEADER, "1");
        return response;
      },
    },
  },
});
