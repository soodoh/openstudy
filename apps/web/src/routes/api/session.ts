import { createFileRoute } from "@tanstack/react-router";
import { getGlobalInstanceRuntime } from "../../server/runtime-registry";

const JSON_NO_STORE = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
} as const;

export const Route = createFileRoute("/api/session")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const session = await getGlobalInstanceRuntime().getActiveSession(request.headers);
        if (!session) {
          return new Response(JSON.stringify({ error: "unauthorized" }), {
            status: 401,
            headers: JSON_NO_STORE,
          });
        }
        return new Response(JSON.stringify(session), {
          status: 200,
          headers: JSON_NO_STORE,
        });
      },
    },
  },
});
