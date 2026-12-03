import { createFileRoute } from "@tanstack/react-router";
import { handleLivenessProbe } from "../server/health";

export const Route = createFileRoute("/health/live")({
  server: {
    handlers: {
      GET: ({ request }) => handleLivenessProbe(request.method),
      HEAD: ({ request }) => handleLivenessProbe(request.method),
    },
  },
});
