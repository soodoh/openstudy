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
        const runtime = getGlobalInstanceRuntime();
        const session = await runtime.getActiveSession(request.headers);
        const headers = new Headers(JSON_NO_STORE);
        const offlineGrantUpdate = runtime.getOfflineGrantCookieUpdate(request.headers);
        if (offlineGrantUpdate) headers.append("set-cookie", offlineGrantUpdate);
        return new Response(JSON.stringify(session ?? { error: "unauthorized" }), {
          status: session ? 200 : 401,
          headers,
        });
      },
    },
  },
});
