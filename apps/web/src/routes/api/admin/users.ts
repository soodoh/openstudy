import { createFileRoute } from "@tanstack/react-router";
import { jsonNoStore, requireAdminApiRequest } from "../../../server/runtime-registry";

export const Route = createFileRoute("/api/admin/users")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await requireAdminApiRequest(request);
        if (!gate.ok) {
          return gate.response;
        }
        const result = await gate.runtime.listUsers(gate.session.user.id);
        if (!result.ok) {
          return jsonNoStore({ error: result.error }, result.status);
        }
        return jsonNoStore({ users: result.users }, 200);
      },
    },
  },
});
