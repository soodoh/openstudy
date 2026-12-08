import { createFileRoute } from "@tanstack/react-router";
import { appApiHandlers } from "../../../server/app-api";

export const Route = createFileRoute("/api/collection/notes/$noteId")({
  server: { handlers: appApiHandlers("/api/collection/notes/$noteId") },
});
