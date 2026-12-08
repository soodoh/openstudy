import { createFileRoute } from "@tanstack/react-router";
import { appApiHandlers } from "../../server/app-api";

export const Route = createFileRoute("/api/personal-access-tokens/$tokenId/revoke")({
  server: { handlers: appApiHandlers("/api/personal-access-tokens/$tokenId/revoke") },
});
