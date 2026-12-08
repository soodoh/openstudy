import { createFileRoute } from "@tanstack/react-router";
import { appApiHandlers } from "../../server/app-api";

export const Route = createFileRoute("/api/invitations/$token")({
  server: { handlers: appApiHandlers("/api/invitations/$token") },
});
