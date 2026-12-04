import { createFileRoute } from "@tanstack/react-router";
import { jsonNoStore, requireAdminApiRequest } from "../../../server/runtime-registry";

export const Route = createFileRoute("/api/admin/users/$userId/status")({
  server: {
    handlers: {
      PATCH: async ({ params, request }) => {
        const gate = await requireAdminApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        let body: { disabled?: unknown };
        try {
          body = (await request.json()) as { disabled?: unknown };
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        if (typeof body.disabled !== "boolean") {
          return jsonNoStore({ error: "disabled boolean is required." }, 400);
        }

        const result = await gate.runtime.setUserDisabled(
          gate.session.user.id,
          params.userId,
          body.disabled,
        );
        if (!result.ok) {
          return jsonNoStore({ error: result.error }, result.status);
        }
        return jsonNoStore({ user: result.user }, 200);
      },
    },
  },
});
