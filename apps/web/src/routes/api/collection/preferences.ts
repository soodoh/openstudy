import { createFileRoute } from "@tanstack/react-router";
import { appApiHandlers } from "../../../server/app-api";

export const Route = createFileRoute("/api/collection/preferences")({
  server: { handlers: appApiHandlers("/api/collection/preferences") },
});
