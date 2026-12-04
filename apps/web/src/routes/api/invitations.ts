import { createFileRoute } from "@tanstack/react-router";
import { getGlobalInstanceRuntime } from "../../server/runtime-registry";

const JSON_NO_STORE = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
} as const;

export const Route = createFileRoute("/api/invitations")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const runtime = getGlobalInstanceRuntime();
        const session = await runtime.getActiveSession(request.headers);
        if (!session) {
          return new Response(JSON.stringify({ error: "unauthorized" }), {
            status: 401,
            headers: JSON_NO_STORE,
          });
        }
        if (session.user.role !== "admin") {
          return new Response(JSON.stringify({ error: "forbidden" }), {
            status: 403,
            headers: JSON_NO_STORE,
          });
        }

        let body: { email?: unknown; expiresInHours?: unknown };
        try {
          body = (await request.json()) as { email?: unknown; expiresInHours?: unknown };
        } catch {
          return new Response(JSON.stringify({ error: "Invalid JSON payload." }), {
            status: 400,
            headers: JSON_NO_STORE,
          });
        }

        if (typeof body.email !== "string") {
          return new Response(JSON.stringify({ error: "email is required." }), {
            status: 400,
            headers: JSON_NO_STORE,
          });
        }

        const result = await runtime.createInvitation(session.user.id, {
          email: body.email,
          expiresInHours: typeof body.expiresInHours === "number" ? body.expiresInHours : undefined,
        });

        if (!result.ok) {
          return new Response(JSON.stringify({ error: result.error }), {
            status: result.status,
            headers: JSON_NO_STORE,
          });
        }

        return new Response(
          JSON.stringify({
            invitation: {
              id: result.id,
              email: result.email,
              token: result.token,
              invitePath: result.invitePath,
              expiresAt: result.expiresAt,
            },
          }),
          {
            status: 201,
            headers: JSON_NO_STORE,
          },
        );
      },
    },
  },
});
