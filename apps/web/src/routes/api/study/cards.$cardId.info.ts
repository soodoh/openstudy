import { createFileRoute } from "@tanstack/react-router";
import { appApiHandlers } from "../../../server/app-api";

export const Route = createFileRoute("/api/study/cards/$cardId/info")({
  server: { handlers: appApiHandlers("/api/study/cards/$cardId/info") },
});
