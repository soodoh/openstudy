import type { DomainCommandEnvelope } from "@openstudy/domain";
import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  requireAuthenticatedApiRequest,
} from "../../../server/route-helpers";

export const Route = createFileRoute("/api/collection/commands")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        let envelope: DomainCommandEnvelope;
        try {
          envelope = (await request.json()) as DomainCommandEnvelope;
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        const result = gate.runtime.executeCollectionCommand(gate.session.user.id, envelope);
        if (!result.ok) {
          return commandErrorResponse(result);
        }

        return jsonNoStore({ receipt: result.receipt }, 200);
      },
    },
  },
});
