import { createFileRoute } from "@tanstack/react-router";
import { appApiHandlers } from "../../../server/app-api";

export const Route = createFileRoute("/api/collection/browser/find-replace-preview")({
  server: { handlers: appApiHandlers("/api/collection/browser/find-replace-preview") },
});
