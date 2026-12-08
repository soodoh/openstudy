import { createFileRoute } from "@tanstack/react-router";
import { appApiHandlers } from "../../../server/app-api";

export const Route = createFileRoute("/api/collection/snapshot")({
  server: { handlers: appApiHandlers("/api/collection/snapshot") },
});
