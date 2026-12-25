import { createFileRoute } from "@tanstack/react-router";
import { appApiHandlers } from "../../server/app-api";

export const Route = createFileRoute("/api/email-verification/$token")({
  server: { handlers: appApiHandlers("/api/email-verification/$token") },
});
