import type { DomainCommandEnvelope, DomainCommandErrorCode } from "@openstudy/domain";
import { createFileRoute } from "@tanstack/react-router";
import { jsonNoStore, requireAuthenticatedApiRequest } from "../../../server/route-helpers";

function commandErrorStatus(code: DomainCommandErrorCode): number {
  switch (code) {
    case "INVALID_COMMAND":
      return 400;
    case "FORBIDDEN":
      return 403;
    case "COLLECTION_NOT_FOUND":
    case "ENTITY_NOT_FOUND":
      return 404;
    case "STALE_BASE_REVISION":
    case "IDEMPOTENCY_CONFLICT":
    case "ENTITY_ALREADY_EXISTS":
      return 409;
    case "INVARIANT_VIOLATION":
      return 422;
  }
}

export const Route = createFileRoute("/api/collection/commands")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        let envelope: DomainCommandEnvelope;
        try {
          envelope = (await request.json()) as DomainCommandEnvelope;
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        const result = gate.runtime.executeCollectionCommand(gate.session.user.id, envelope);
        if (!result.ok) {
          return jsonNoStore(
            {
              error: result.message,
              code: result.code,
              ...(result.currentRevision !== undefined
                ? { currentRevision: result.currentRevision }
                : {}),
            },
            commandErrorStatus(result.code),
          );
        }

        return jsonNoStore({ receipt: result.receipt }, 200);
      },
    },
  },
});
