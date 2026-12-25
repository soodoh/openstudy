import { mutationOp, queryOp, readOperation } from "./operation";

type UiPreferences = {
  readonly browser?: Record<string, unknown>;
  readonly study?: Record<string, unknown>;
};

/** Whole-Collection reads and settings: overview, preferences, Anki import and export. */
export const COLLECTION_OPERATIONS = [
  queryOp({
    method: "GET",
    path: "/api/collection/overview",
    gate: "session",
    parse: () => undefined,
    run: (caller) => caller.collection.getCollectionOverview(),
    key: "overview",
  }),
  mutationOp({
    method: "PATCH",
    path: "/api/collection/preferences",
    gate: "session",
    async parse(request) {
      const body = await request.json();
      const ui = body.uiPreferences;
      const uiPreferences =
        ui !== undefined && ui !== null && typeof ui === "object" && !Array.isArray(ui)
          ? (ui as UiPreferences)
          : undefined;
      return {
        ...(typeof body.timezone === "string" ? { timezone: body.timezone } : {}),
        ...(typeof body.timezoneAutomatic === "boolean"
          ? { timezoneAutomatic: body.timezoneAutomatic }
          : {}),
        ...(body.automaticUpdate !== undefined
          ? { automaticUpdate: body.automaticUpdate as true }
          : {}),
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
        ...readOperation(body),
      };
    },
    run: (caller, input) => caller.collection.updateCollectionPreferences(input),
    body: (data) => ({ collection: data.collection }),
    status: 200,
    views: () => ["overview"],
  }),
] as const;
