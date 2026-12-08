import { createFileRoute } from "@tanstack/react-router";
import { appApiHandlers } from "../../server/app-api";

export const Route = createFileRoute("/api/media")({
  server: { handlers: appApiHandlers("/api/media") },
});
