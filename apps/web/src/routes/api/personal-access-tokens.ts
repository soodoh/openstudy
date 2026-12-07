import { createFileRoute } from "@tanstack/react-router";
import {
  handleCreatePersonalAccessTokenRequest,
  handleListPersonalAccessTokensRequest,
} from "../../server/route-helpers";

// Session-only PAT management. Deliberately outside /api/v1: a PAT cannot manage PATs.
export const Route = createFileRoute("/api/personal-access-tokens")({
  server: {
    handlers: {
      GET: ({ request }) => handleListPersonalAccessTokensRequest(request),
      POST: ({ request }) => handleCreatePersonalAccessTokenRequest(request),
    },
  },
});
