import { createFileRoute } from "@tanstack/react-router";
import {
  handleCreateInvitationApiRequest,
  jsonNoStore,
  requireAdminApiRequest,
} from "../../../server/runtime-registry";

export const Route = createFileRoute("/api/admin/invitations")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await requireAdminApiRequest(request);
        if (!gate.ok) {
          return gate.response;
        }
        const result = await gate.runtime.listInvitations(gate.session.user.id);
        if (!result.ok) {
          return jsonNoStore({ error: result.error }, result.status);
        }
        return jsonNoStore({ invitations: result.invitations }, 200);
      },
      POST: ({ request }) => handleCreateInvitationApiRequest(request),
    },
  },
});
