import { createFileRoute } from "@tanstack/react-router";
import { handleRevokePersonalAccessTokenRequest } from "../../server/route-helpers";

export const Route = createFileRoute("/api/personal-access-tokens/$tokenId/revoke")({
  server: {
    handlers: {
      POST: ({ params, request }) =>
        handleRevokePersonalAccessTokenRequest(request, params.tokenId),
    },
  },
});
