import { createFileRoute } from "@tanstack/react-router";
import { handleReadinessProbe } from "../server/health";
import { getGlobalReadinessTarget } from "../server/runtime-registry";

export const Route = createFileRoute("/health/ready")({
  server: {
    handlers: {
      GET: ({ request }) => handleReadinessProbe(getGlobalReadinessTarget(), request.method),
      HEAD: ({ request }) => handleReadinessProbe(getGlobalReadinessTarget(), request.method),
    },
  },
});
