import type { AnkiExportScope } from "@openstudy/anki-interop/export-report";
import { createFileRoute } from "@tanstack/react-router";
import {
  jsonNoStore,
  parseStringArray,
  requireAuthenticatedApiRequest,
} from "../../../server/route-helpers";

export const Route = createFileRoute("/api/collection/anki-export")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) return gate.response;
        const body = (await request.json().catch(() => null)) as {
          format?: unknown;
          deckIds?: unknown;
          includeMedia?: unknown;
          includeScheduling?: unknown;
        } | null;
        if (!body || typeof body.includeMedia !== "boolean")
          return jsonNoStore({ error: "Choose whether to include Media Assets." }, 400);
        if (body.includeScheduling !== undefined && typeof body.includeScheduling !== "boolean")
          return jsonNoStore(
            { error: "Choose whether to include Scheduling State and Reviews." },
            400,
          );
        let scope: AnkiExportScope;
        if (body.format === "colpkg") scope = { format: "colpkg" };
        else if (body.format === "apkg") {
          const deckIds = parseStringArray(body.deckIds, "deckIds");
          if (deckIds instanceof Response) return deckIds;
          if (!deckIds?.length || deckIds.some((id) => !id || id.length > 128))
            return jsonNoStore({ error: "Select at least one active Deck to export." }, 400);
          scope = { format: "apkg", deckIds };
        } else return jsonNoStore({ error: "Choose a supported Anki export format." }, 400);
        const result = gate.runtime.prepareAnkiExport(gate.session.user.id, {
          scope,
          includeMedia: body.includeMedia,
          ...(body.includeScheduling !== undefined && {
            includeScheduling: body.includeScheduling,
          }),
        });
        if (!result.ok) return jsonNoStore({ error: result.error }, result.status);
        // The report and download describe the same snapshot, even if the Collection changes afterwards.
        const form = new FormData();
        form.append("report", JSON.stringify(result.data.report));
        form.append(
          "archive",
          new File([new Uint8Array(result.data.bytes)], `openstudy.${scope.format}`, {
            type: "application/octet-stream",
          }),
        );
        return new Response(form, { headers: { "cache-control": "no-store" } });
      },
    },
  },
});
