import { createFileRoute } from "@tanstack/react-router";
import { handleSessionApiRequest } from "../../server/route-helpers";

export const Route = createFileRoute("/api/session")({
  server: {
    handlers: {
      GET: ({ request }) => handleSessionApiRequest(request),
    },
  },
});
