import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  parseOptionalBaseRevision,
  requireAuthenticatedApiRequest,
} from "../../../server/route-helpers";

export const Route = createFileRoute("/api/collection/preferences")({
  server: {
    handlers: {
      PATCH: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        let body: {
          timezone?: unknown;
          dayRolloverHour?: unknown;
          trashRetentionDays?: unknown;
          unusedMediaCleanupEnabled?: unknown;
          unusedMediaCleanupHour?: unknown;
          unusedMediaGraceHours?: unknown;
          uiPreferences?: unknown;
          operationId?: unknown;
          baseRevision?: unknown;
        };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        const uiPreferences =
          body.uiPreferences !== undefined &&
          body.uiPreferences !== null &&
          typeof body.uiPreferences === "object" &&
          !Array.isArray(body.uiPreferences)
            ? (body.uiPreferences as {
                readonly browser?: Record<string, unknown>;
                readonly study?: Record<string, unknown>;
              })
            : undefined;

        const result = gate.runtime.updateCollectionPreferences(gate.session.user.id, {
          ...(typeof body.timezone === "string" ? { timezone: body.timezone } : {}),
          ...(typeof body.dayRolloverHour === "number"
            ? { dayRolloverHour: body.dayRolloverHour }
            : {}),
          ...(typeof body.trashRetentionDays === "number"
            ? { trashRetentionDays: body.trashRetentionDays }
            : {}),
          ...(typeof body.unusedMediaCleanupEnabled === "boolean"
            ? { unusedMediaCleanupEnabled: body.unusedMediaCleanupEnabled }
            : {}),
          ...(typeof body.unusedMediaCleanupHour === "number"
            ? { unusedMediaCleanupHour: body.unusedMediaCleanupHour }
            : {}),
          ...(typeof body.unusedMediaGraceHours === "number"
            ? { unusedMediaGraceHours: body.unusedMediaGraceHours }
            : {}),
          ...(uiPreferences !== undefined ? { uiPreferences } : {}),
          operationId: typeof body.operationId === "string" ? body.operationId : undefined,
          baseRevision: parseOptionalBaseRevision(body.baseRevision),
        });

        if (!result.ok) {
          return commandErrorResponse(result);
        }

        const overviewRes = gate.runtime.getCollectionOverview(gate.session.user.id);
        return jsonNoStore(
          {
            collection: result.data.collection,
            receipt: result.receipt,
            ...(overviewRes.ok ? { overview: overviewRes.data } : {}),
          },
          200,
        );
      },
    },
  },
});
