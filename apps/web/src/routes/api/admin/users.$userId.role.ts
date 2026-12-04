import { createFileRoute } from "@tanstack/react-router";
import { jsonNoStore, requireAdminApiRequest } from "../../../server/runtime-registry";

export const Route = createFileRoute("/api/admin/users/$userId/role")({
  server: {
    handlers: {
      PATCH: async ({ params, request }) => {
        const gate = await requireAdminApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        let body: { role?: unknown };
        try {
          body = (await request.json()) as { role?: unknown };
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        if (body.role !== "admin" && body.role !== "user") {
          return jsonNoStore({ error: 'role must be "admin" or "user".' }, 400);
        }

        const result = await gate.runtime.setUserRole(
          gate.session.user.id,
          params.userId,
          body.role,
        );
        if (!result.ok) {
          return jsonNoStore({ error: result.error }, result.status);
        }
        return jsonNoStore({ user: result.user }, 200);
      },
    },
  },
});
