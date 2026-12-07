import { createFileRoute } from "@tanstack/react-router";
import { getGlobalInstanceRuntime } from "../../../server/runtime-registry";

// Every /api/v1 request goes to one server-side dispatcher (src/server/public-api), which
// owns routing, Bearer PAT authentication, scopes, and problem+json errors.
export const Route = createFileRoute("/api/v1/$")({
  server: {
    handlers: {
      ANY: ({ request }) => getGlobalInstanceRuntime().handlePublicApiRequest(request),
    },
  },
});
