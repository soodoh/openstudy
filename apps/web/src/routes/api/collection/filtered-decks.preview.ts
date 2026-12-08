import { createFileRoute } from "@tanstack/react-router";
import { appApiHandlers } from "../../../server/app-api";

export const Route = createFileRoute("/api/collection/filtered-decks/preview")({
  server: { handlers: appApiHandlers("/api/collection/filtered-decks/preview") },
});
