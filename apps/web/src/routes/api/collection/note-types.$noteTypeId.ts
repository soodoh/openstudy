import { createFileRoute } from "@tanstack/react-router";
import { appApiHandlers } from "../../../server/app-api";

export const Route = createFileRoute("/api/collection/note-types/$noteTypeId")({
  server: { handlers: appApiHandlers("/api/collection/note-types/$noteTypeId") },
});
