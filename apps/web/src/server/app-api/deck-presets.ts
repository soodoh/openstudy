import type { DeckPresetConfig, RescheduleMode } from "@openstudy/domain";
import { jsonNoStore } from "../route-helpers";
import { customOp, mutationOp, queryOp, readOperation, reject } from "./operation";

function rescheduleMode(value: unknown): RescheduleMode {
  if (value !== "memory_state" && value !== "replay_history") {
    reject(400, 'mode must be "memory_state" or "replay_history".');
  }
  return value;
}

/** Deck Presets: list, create, edit, delete, and FSRS reschedule with its preview. */
export const DECK_PRESET_OPERATIONS = [
  customOp({
    method: "GET",
    path: "/api/collection/deck-presets",
    gate: "session",
    parse: () => undefined,
    handle(caller) {
      const overview = caller.collection.getCollectionOverview();
      if (!overview.ok) return jsonNoStore({ error: overview.error }, overview.status);
      return jsonNoStore(
        {
          presets: overview.data.presets,
          defaultPresetId: overview.data.defaultPresetId,
          overview: overview.data,
        },
        200,
      );
    },
  }),
  mutationOp({
    method: "POST",
    path: "/api/collection/deck-presets",
    gate: "session",
    async parse(request) {
      const body = await request.json();
      if (typeof body.name !== "string" || body.name.trim().length === 0) {
        reject(400, "name is required.");
      }
      if (!body.config || typeof body.config !== "object") reject(400, "config is required.");
      return {
        id: typeof body.id === "string" ? body.id : undefined,
        name: body.name as string,
        config: body.config as DeckPresetConfig,
        ...readOperation(body),
      };
    },
    run: (caller, input) => caller.collection.createDeckPreset(input),
    body: (data) => ({ presetId: data.presetId }),
    status: "result",
    views: () => ["overview"],
  }),
  mutationOp({
    method: "PATCH",
    path: "/api/collection/deck-presets/$presetId",
    gate: "session",
    async parse(request) {
      const presetId = request.param("presetId");
      const body = await request.json();
      const hasName = body.name !== undefined;
      const hasConfig = body.config !== undefined;
      if (!hasName && !hasConfig) reject(400, "Provide name and/or config to update.");
      if (hasName && typeof body.name !== "string") reject(400, "name must be a string.");
      if (hasConfig && (!body.config || typeof body.config !== "object")) {
        reject(400, "config must be an object.");
      }
      return {
        presetId,
        ...(hasName ? { name: body.name as string } : {}),
        ...(hasConfig ? { config: body.config as DeckPresetConfig } : {}),
        ...readOperation(body),
      };
    },
    run: (caller, input) => caller.collection.updateDeckPreset(input),
    body: (data) => ({ presetId: data.presetId }),
    status: 200,
    views: () => ["overview"],
  }),
  mutationOp({
    method: "DELETE",
    path: "/api/collection/deck-presets/$presetId",
    gate: "session",
    async parse(request) {
      const presetId = request.param("presetId");
      const body = await request.json({ whenDeclared: true });
      return { presetId, ...readOperation(body) };
    },
    run: (caller, input) => caller.collection.deleteDeckPreset(input),
    body: (data) => ({ presetId: data.presetId }),
    status: 200,
    views: () => ["overview"],
  }),
  mutationOp({
    method: "POST",
    path: "/api/collection/deck-presets/$presetId/reschedule",
    gate: "session",
    async parse(request) {
      const presetId = request.param("presetId");
      const body = await request.json();
      return { presetId, mode: rescheduleMode(body.mode), ...readOperation(body) };
    },
    run: (caller, input) => caller.collection.rescheduleDeckPresetCards(input),
    body: (data, input) => ({
      presetId: input.presetId,
      affectedCardIds: data.affectedCardIds,
      affectedCount: data.affectedCardIds.length,
    }),
    status: 200,
    views: () => ["overview"],
  }),
  queryOp({
    method: "POST",
    path: "/api/collection/deck-presets/$presetId/reschedule-preview",
    gate: "session",
    async parse(request) {
      const presetId = request.param("presetId");
      const body = await request.json();
      return {
        presetId,
        mode: rescheduleMode(body.mode),
        ...(body.configOverride && typeof body.configOverride === "object"
          ? { configOverride: body.configOverride as DeckPresetConfig }
          : {}),
      };
    },
    run: (caller, input) => caller.collection.previewDeckPresetReschedule(input),
    key: "preview",
  }),
] as const;
