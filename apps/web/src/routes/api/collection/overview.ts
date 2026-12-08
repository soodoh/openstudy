import { createFileRoute } from "@tanstack/react-router";
import { appApiHandlers } from "../../../server/app-api";

export const Route = createFileRoute("/api/collection/overview")({
  server: { handlers: appApiHandlers("/api/collection/overview") },
});
