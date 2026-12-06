import { createFileRoute } from "@tanstack/react-router";
import { jsonNoStore, requireAuthenticatedApiRequest } from "../../../server/route-helpers";

export const Route = createFileRoute("/api/collection/snapshot")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) return gate.response;
        const result = gate.runtime.getCollectionSnapshot(gate.session.user.id);
        return result.ok
          ? jsonNoStore(result.data, 200)
          : jsonNoStore({ error: result.error }, result.status);
      },
    },
  },
});
