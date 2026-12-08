import { createFileRoute } from "@tanstack/react-router";
import { appApiHandlers } from "../../../server/app-api";

export const Route = createFileRoute("/api/admin/users/$userId/status")({
  server: { handlers: appApiHandlers("/api/admin/users/$userId/status") },
});
