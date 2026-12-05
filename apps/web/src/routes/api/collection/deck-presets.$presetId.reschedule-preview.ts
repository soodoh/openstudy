import type { DeckPresetConfig, RescheduleMode } from "@openstudy/domain";
import { createFileRoute } from "@tanstack/react-router";
import { jsonNoStore, requireAuthenticatedApiRequest } from "../../../server/route-helpers";

export const Route = createFileRoute("/api/collection/deck-presets/$presetId/reschedule-preview")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        const presetId = params.presetId;
        if (!presetId) {
          return jsonNoStore({ error: "presetId is required." }, 400);
        }

        let body: { mode?: unknown; configOverride?: unknown };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        if (body.mode !== "memory_state" && body.mode !== "replay_history") {
          return jsonNoStore({ error: 'mode must be "memory_state" or "replay_history".' }, 400);
        }

        const result = gate.runtime.previewDeckPresetReschedule(gate.session.user.id, {
          presetId,
          mode: body.mode as RescheduleMode,
          ...(body.configOverride && typeof body.configOverride === "object"
            ? { configOverride: body.configOverride as DeckPresetConfig }
            : {}),
        });

        if (!result.ok) {
          return jsonNoStore({ error: result.error }, result.status);
        }

        return jsonNoStore({ preview: result.data }, 200);
      },
    },
  },
});
