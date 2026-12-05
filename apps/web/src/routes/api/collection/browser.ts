import type { BrowserCardColumnKey, BrowserNoteColumnKey } from "@openstudy/domain";
import { createFileRoute } from "@tanstack/react-router";
import { jsonNoStore, requireAuthenticatedApiRequest } from "../../../server/route-helpers";

export const Route = createFileRoute("/api/collection/browser")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request);
        if (!gate.ok) {
          return gate.response;
        }

        const url = new URL(request.url);
        const modeParam = url.searchParams.get("mode");
        const mode = modeParam === "notes" ? "notes" : "cards";
        const query = url.searchParams.get("q") ?? "";
        const sortByParam = url.searchParams.get("sortBy");
        const sortDirParam = url.searchParams.get("sortDir");
        const sortDirection =
          sortDirParam === "asc" || sortDirParam === "desc" ? sortDirParam : undefined;

        const result = gate.runtime.queryCollectionBrowser(gate.session.user.id, {
          mode,
          query,
          sortBy: (sortByParam ?? undefined) as
            | BrowserCardColumnKey
            | BrowserNoteColumnKey
            | undefined,
          sortDirection,
        });

        if (!result.ok) {
          return jsonNoStore({ error: result.error }, result.status);
        }

        return jsonNoStore({ browser: result.data }, 200);
      },
    },
  },
});
