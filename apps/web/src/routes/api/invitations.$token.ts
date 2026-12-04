import { createFileRoute } from "@tanstack/react-router";
import { getGlobalInstanceRuntime } from "../../server/runtime-registry";

const JSON_NO_STORE = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
} as const;

export const Route = createFileRoute("/api/invitations/$token")({
  server: {
    handlers: {
      GET: ({ params }) => {
        const preview = getGlobalInstanceRuntime().previewInvitation(params.token);
        if (!preview.valid) {
          const status =
            preview.reason === "not_found" || preview.reason === "unsupported_mode" ? 404 : 410;
          return new Response(JSON.stringify(preview), {
            status,
            headers: JSON_NO_STORE,
          });
        }
        return new Response(JSON.stringify(preview), {
          status: 200,
          headers: JSON_NO_STORE,
        });
      },
      POST: async ({ params, request }) => {
        let body: { name?: unknown; password?: unknown; timezone?: unknown };
        try {
          body = (await request.json()) as {
            name?: unknown;
            password?: unknown;
            timezone?: unknown;
          };
        } catch {
          return new Response(JSON.stringify({ error: "Invalid JSON payload." }), {
            status: 400,
            headers: JSON_NO_STORE,
          });
        }

        if (typeof body.name !== "string" || typeof body.password !== "string") {
          return new Response(JSON.stringify({ error: "name and password are required." }), {
            status: 400,
            headers: JSON_NO_STORE,
          });
        }

        return getGlobalInstanceRuntime().redeemInvitation({
          token: params.token,
          name: body.name,
          password: body.password,
          timezone: typeof body.timezone === "string" ? body.timezone : undefined,
          headers: request.headers,
        });
      },
    },
  },
});
