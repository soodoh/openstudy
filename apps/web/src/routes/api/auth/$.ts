import { createFileRoute } from "@tanstack/react-router";
import { getGlobalInstanceRuntime } from "../../../server/runtime-registry";

async function handleAuth(request: Request): Promise<Response> {
  const response = await getGlobalInstanceRuntime().handleAuthRequest(request);
  if (!response.headers.has("cache-control")) {
    const headers = new Headers(response.headers);
    headers.set("cache-control", "no-store");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
  return response;
}

export const Route = createFileRoute("/api/auth/$")({
  server: {
    handlers: {
      GET: ({ request }) => handleAuth(request),
      POST: ({ request }) => handleAuth(request),
    },
  },
});
