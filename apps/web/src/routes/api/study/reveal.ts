import { createFileRoute } from "@tanstack/react-router";
import { appApiHandlers } from "../../../server/app-api";

export const Route = createFileRoute("/api/study/reveal")({
  server: { handlers: appApiHandlers("/api/study/reveal") },
});
