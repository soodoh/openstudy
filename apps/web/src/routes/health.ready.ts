import { createFileRoute } from "@tanstack/react-router";
import { handleReadinessProbe } from "../server/health";
import { getGlobalInstanceRuntime } from "../server/runtime";

export const Route = createFileRoute("/health/ready")({
  server: {
    handlers: {
      GET: ({ request }) => handleReadinessProbe(getGlobalInstanceRuntime(), request.method),
      HEAD: ({ request }) => handleReadinessProbe(getGlobalInstanceRuntime(), request.method),
    },
  },
});
