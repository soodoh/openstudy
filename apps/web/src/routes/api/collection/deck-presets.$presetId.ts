import { createFileRoute } from "@tanstack/react-router";
import { appApiHandlers } from "../../../server/app-api";

export const Route = createFileRoute("/api/collection/deck-presets/$presetId")({
  server: { handlers: appApiHandlers("/api/collection/deck-presets/$presetId") },
});
