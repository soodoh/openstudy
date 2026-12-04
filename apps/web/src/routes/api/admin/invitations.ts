import { createFileRoute } from "@tanstack/react-router";
import { jsonNoStore, requireAdminApiRequest } from "../../../server/runtime-registry";

export const Route = createFileRoute("/api/admin/invitations")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await requireAdminApiRequest(request);
        if (!gate.ok) {
          return gate.response;
        }
        const result = await gate.runtime.listInvitations(gate.session.user.id);
        if (!result.ok) {
          return jsonNoStore({ error: result.error }, result.status);
        }
        return jsonNoStore({ invitations: result.invitations }, 200);
      },
      POST: async ({ request }) => {
        const gate = await requireAdminApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        let body: { email?: unknown; expiresInHours?: unknown };
        try {
          body = (await request.json()) as { email?: unknown; expiresInHours?: unknown };
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        if (typeof body.email !== "string") {
          return jsonNoStore({ error: "email is required." }, 400);
        }

        const result = await gate.runtime.createInvitation(gate.session.user.id, {
          email: body.email,
          expiresInHours: typeof body.expiresInHours === "number" ? body.expiresInHours : undefined,
        });
        if (!result.ok) {
          return jsonNoStore({ error: result.error }, result.status);
        }

        return jsonNoStore(
          {
            invitation: {
              id: result.id,
              email: result.email,
              token: result.token,
              invitePath: result.invitePath,
              expiresAt: result.expiresAt,
            },
          },
          201,
        );
      },
    },
  },
});
