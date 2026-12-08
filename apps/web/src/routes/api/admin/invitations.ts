import { createFileRoute } from "@tanstack/react-router";
import { appApiHandlers } from "../../../server/app-api";

export const Route = createFileRoute("/api/admin/invitations")({
  server: { handlers: appApiHandlers("/api/admin/invitations") },
});
