import { createFileRoute } from "@tanstack/react-router";
import { appApiHandlers } from "../../../server/app-api";

export const Route = createFileRoute("/api/collection/decks/$deckId")({
  server: { handlers: appApiHandlers("/api/collection/decks/$deckId") },
});
