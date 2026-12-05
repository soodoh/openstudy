import { createFileRoute } from "@tanstack/react-router";
import { jsonNoStore, requireAuthenticatedApiRequest } from "../../../server/route-helpers";

const SESSION_ID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/;

async function updateSession(request: Request, confirm: boolean): Promise<Response> {
  const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
  if (!gate.ok) return gate.response;
  const params = new URL(request.url).searchParams;
  const sessionId = params.get("sessionId");
  if (!sessionId || !SESSION_ID.test(sessionId))
    return jsonNoStore({ error: "An Import session ID is required." }, 400);
  const result = confirm
    ? gate.runtime.confirmAnkiImport(
        gate.session.user.id,
        sessionId,
        params.get("confirmReplacement") === "true",
      )
    : gate.runtime.cancelAnkiImport(gate.session.user.id, sessionId);
  return result.ok
    ? jsonNoStore(result.data, 200)
    : jsonNoStore({ error: result.error }, result.status);
}

export const Route = createFileRoute("/api/collection/anki-import")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) return gate.response;
        const params = new URL(request.url).searchParams;
        const filename = params.get("filename");
        const mode = params.get("mode") ?? "additive";
        if (
          mode !== "additive" &&
          mode !== "skip_existing" &&
          mode !== "copies" &&
          mode !== "replace"
        ) {
          return jsonNoStore({ error: "Choose a supported Import mode." }, 400);
        }
        const overwriteScheduling = params.get("overwriteScheduling");
        if (
          overwriteScheduling !== null &&
          overwriteScheduling !== "false" &&
          (overwriteScheduling !== "true" || mode !== "additive")
        ) {
          return jsonNoStore(
            { error: "Scheduling overwrite is only available for Additive merge." },
            400,
          );
        }
        if (!request.body || !filename || filename.length > 512) {
          return jsonNoStore({ error: "An Anki archive upload is required." }, 400);
        }
        const result = await gate.runtime.stageAnkiImport(gate.session.user.id, {
          filename,
          mode,
          overwriteScheduling: overwriteScheduling === "true",
          body: request.body,
        });
        return result.ok
          ? jsonNoStore(result.data, 201)
          : jsonNoStore({ error: result.error }, result.status);
      },
      PUT: ({ request }) => updateSession(request, true),
      DELETE: ({ request }) => updateSession(request, false),
    },
  },
});
