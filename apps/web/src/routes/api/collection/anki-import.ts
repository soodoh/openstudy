import { createFileRoute } from "@tanstack/react-router";
import { appApiHandlers } from "../../../server/app-api";

export const Route = createFileRoute("/api/collection/anki-import")({
  server: { handlers: appApiHandlers("/api/collection/anki-import") },
});
