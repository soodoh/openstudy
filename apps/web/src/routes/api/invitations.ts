import { createFileRoute } from "@tanstack/react-router";
import { handleCreateInvitationApiRequest } from "../../server/runtime-registry";

export const Route = createFileRoute("/api/invitations")({
  server: {
    handlers: {
      POST: ({ request }) => handleCreateInvitationApiRequest(request),
    },
  },
});
