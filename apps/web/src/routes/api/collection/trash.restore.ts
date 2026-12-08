import { createFileRoute } from "@tanstack/react-router";
import { appApiHandlers } from "../../../server/app-api";

export const Route = createFileRoute("/api/collection/trash/restore")({
  server: { handlers: appApiHandlers("/api/collection/trash/restore") },
});
