import { createFileRoute } from "@tanstack/react-router";
import { appApiHandlers } from "../../../server/app-api";

export const Route = createFileRoute("/api/collection/notes/duplicate-check")({
  server: { handlers: appApiHandlers("/api/collection/notes/duplicate-check") },
});
