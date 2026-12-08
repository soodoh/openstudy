import type { AnkiExportScope } from "@openstudy/anki-interop/export-report";
import { jsonNoStore } from "../route-helpers";
import type { AnkiImportInput } from "../runtime-registry";
import { customOp, queryOp, reject, stringArray } from "./operation";

const SESSION_ID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/;

function importSessionId(url: URL): string {
  const sessionId = url.searchParams.get("sessionId");
  if (!sessionId || !SESSION_ID.test(sessionId)) reject(400, "An Import session ID is required.");
  return sessionId;
}

/** Anki import (stage, confirm, cancel) and export. */
export const ANKI_OPERATIONS = [
  customOp({
    method: "POST",
    path: "/api/collection/anki-import",
    gate: "session",
    parse({ url, request }): AnkiImportInput {
      const filename = url.searchParams.get("filename");
      const mode = url.searchParams.get("mode") ?? "additive";
      if (
        mode !== "additive" &&
        mode !== "skip_existing" &&
        mode !== "copies" &&
        mode !== "replace"
      ) {
        return reject(400, "Choose a supported Import mode.");
      }
      const overwriteScheduling = url.searchParams.get("overwriteScheduling");
      if (
        overwriteScheduling !== null &&
        overwriteScheduling !== "false" &&
        (overwriteScheduling !== "true" || mode !== "additive")
      ) {
        reject(400, "Scheduling overwrite is only available for Additive merge.");
      }
      if (!request.body || !filename || filename.length > 512) {
        return reject(400, "An Anki archive upload is required.");
      }
      return {
        filename,
        mode,
        overwriteScheduling: overwriteScheduling === "true",
        body: request.body,
      };
    },
    async handle(caller, input) {
      const result = await caller.collection.stageAnkiImport(input);
      return result.ok
        ? jsonNoStore(result.data, 201)
        : jsonNoStore({ error: result.error }, result.status);
    },
  }),
  queryOp({
    method: "PUT",
    path: "/api/collection/anki-import",
    gate: "session",
    parse: ({ url }) => ({
      sessionId: importSessionId(url),
      confirmReplacement: url.searchParams.get("confirmReplacement") === "true",
    }),
    run: (caller, input) =>
      caller.collection.confirmAnkiImport(input.sessionId, input.confirmReplacement),
    key: null,
  }),
  queryOp({
    method: "DELETE",
    path: "/api/collection/anki-import",
    gate: "session",
    parse: ({ url }) => importSessionId(url),
    run: (caller, sessionId) => caller.collection.cancelAnkiImport(sessionId),
    key: null,
  }),
  customOp({
    method: "POST",
    path: "/api/collection/anki-export",
    gate: "session",
    async parse({ request }) {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (!body || typeof body.includeMedia !== "boolean") {
        return reject(400, "Choose whether to include Media Assets.");
      }
      if (body.includeScheduling !== undefined && typeof body.includeScheduling !== "boolean") {
        reject(400, "Choose whether to include Scheduling State and Reviews.");
      }
      let scope: AnkiExportScope;
      if (body.format === "colpkg") scope = { format: "colpkg" };
      else if (body.format === "apkg") {
        const deckIds = stringArray(body.deckIds, "deckIds");
        if (!deckIds?.length || deckIds.some((id) => !id || id.length > 128)) {
          return reject(400, "Select at least one active Deck to export.");
        }
        scope = { format: "apkg", deckIds };
      } else return reject(400, "Choose a supported Anki export format.");
      return {
        scope,
        includeMedia: body.includeMedia,
        ...(body.includeScheduling !== undefined && {
          includeScheduling: body.includeScheduling as boolean,
        }),
      };
    },
    handle(caller, input) {
      const result = caller.collection.prepareAnkiExport(input);
      if (!result.ok) return jsonNoStore({ error: result.error }, result.status);
      // The report and download describe the same snapshot, even if the Collection changes afterwards.
      const form = new FormData();
      form.append("report", JSON.stringify(result.data.report));
      form.append(
        "archive",
        new File([new Uint8Array(result.data.bytes)], `openstudy.${input.scope.format}`, {
          type: "application/octet-stream",
        }),
      );
      return new Response(form, { headers: { "cache-control": "no-store" } });
    },
  }),
] as const;
