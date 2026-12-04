import { createFileRoute } from "@tanstack/react-router";
import { handleCreateInvitationApiRequest } from "../../server/route-helpers";

export const Route = createFileRoute("/api/invitations")({
  server: {
    handlers: {
      POST: ({ request }) => handleCreateInvitationApiRequest(request),
    },
  },
});
