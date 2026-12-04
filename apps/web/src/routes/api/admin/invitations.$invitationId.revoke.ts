import { createFileRoute } from "@tanstack/react-router";
import { jsonNoStore, requireAdminApiRequest } from "../../../server/runtime-registry";

export const Route = createFileRoute("/api/admin/invitations/$invitationId/revoke")({
  server: {
    handlers: {
      POST: async ({ params, request }) => {
        const gate = await requireAdminApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        const result = await gate.runtime.revokeInvitation(
          gate.session.user.id,
          params.invitationId,
        );
        if (!result.ok) {
          return jsonNoStore({ error: result.error }, result.status);
        }
        return jsonNoStore({ invitation: result.invitation }, 200);
      },
    },
  },
});
