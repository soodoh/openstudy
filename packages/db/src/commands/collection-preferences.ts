import {
  type DomainCommand,
  mergeOfflineCollectionPreferences,
  normalizeCollectionUiPreferences,
  type OfflineStudySettingsChange,
} from "@openstudy/domain";
import { decideAutomaticTimezoneChange } from "@openstudy/scheduler";
import { eq } from "drizzle-orm";
import {
  type ReplicaChanges,
  type TimezoneChangeRecord,
  timezoneMovedWithoutUserSinceCheckpoint,
} from "../replica-history";
import { parseJsonSafe } from "../row-mappers";
import { collections } from "../schema";
import { type CommandExecutionContext, CommandExecutionError } from "./shared";

type OnlineCollectionPreferencesPayload = Extract<
  DomainCommand,
  { type: "collection.update_preferences" }
>["payload"];

type OfflineCollectionPreferencesChange = Extract<
  OfflineStudySettingsChange,
  { kind: "collection_preferences" }
>;

interface CollectionPreferenceRow {
  readonly timezone: string;
  readonly timezoneAutomatic: boolean;
  readonly timezoneAwaitingChoice: boolean;
  readonly dayRolloverHour: number;
  readonly uiPreferencesJson: string;
}

interface CollectionPreferenceUpdates {
  timezone?: string;
  timezoneAutomatic?: boolean;
  timezoneAwaitingChoice?: false;
  dayRolloverHour?: number;
  trashRetentionDays?: number;
  unusedMediaCleanupEnabled?: boolean;
  unusedMediaCleanupHour?: number;
  unusedMediaGraceHours?: number;
  uiPreferencesJson?: string;
}

interface PlannedCollectionPreferenceTransition {
  readonly updates: CollectionPreferenceUpdates;
  readonly replicaChanges: ReplicaChanges;
}

function loadCollectionPreferenceRow(ctx: CommandExecutionContext): CollectionPreferenceRow {
  const row = ctx.connection.db
    .select({
      timezone: collections.timezone,
      timezoneAutomatic: collections.timezoneAutomatic,
      timezoneAwaitingChoice: collections.timezoneAwaitingChoice,
      dayRolloverHour: collections.dayRolloverHour,
      uiPreferencesJson: collections.uiPreferencesJson,
    })
    .from(collections)
    .where(eq(collections.id, ctx.collectionId))
    .get();
  if (!row) {
    throw new CommandExecutionError("COLLECTION_NOT_FOUND", "Collection not found.");
  }
  return row;
}

function commitPreferenceTransition(
  ctx: CommandExecutionContext,
  { updates, replicaChanges }: PlannedCollectionPreferenceTransition,
): string[] {
  if (Object.keys(updates).length > 0) {
    ctx.connection.db
      .update(collections)
      .set({ ...updates, updatedAt: ctx.now })
      .where(eq(collections.id, ctx.collectionId))
      .run();
  }
  ctx.recordReplicaChanges(replicaChanges);
  return [ctx.collectionId];
}

function planAutomaticFollowTransition(
  now: number,
  row: CollectionPreferenceRow,
  targetTimezone: string | undefined,
  deferredChange?: { readonly from: string; readonly timezone: string },
): PlannedCollectionPreferenceTransition {
  if (row.timezoneAutomatic && !row.timezoneAwaitingChoice) {
    const decision = decideAutomaticTimezoneChange(now, row, targetTimezone);
    switch (decision.status) {
      case "apply":
        return {
          updates: { timezone: decision.timezone },
          replicaChanges: {
            collection: true,
            timezoneChange: {
              by: "automatic",
              from: row.timezone,
              timezone: decision.timezone,
            },
          },
        };
      case "wait":
      case "unchanged":
      case "invalid":
        break;
      default: {
        const exhaustive: never = decision;
        throw new Error(`Unhandled automatic timezone decision: ${String(exhaustive)}`);
      }
    }
  }
  return {
    updates: {},
    replicaChanges: deferredChange
      ? {
          timezoneChange: {
            by: "automatic-deferred",
            from: deferredChange.from,
            timezone: deferredChange.timezone,
          },
        }
      : {},
  };
}

function resolveRequestedTimezone(
  now: number,
  row: CollectionPreferenceRow,
  {
    requestedTimezone,
    enforceAutomaticMonotonicity,
    nextDayRolloverHour,
  }: {
    readonly requestedTimezone: string;
    readonly enforceAutomaticMonotonicity: boolean;
    readonly nextDayRolloverHour: number;
  },
):
  | { readonly status: "apply"; readonly timezone: string }
  | { readonly status: "wait" | "unchanged" | "invalid" } {
  if (!enforceAutomaticMonotonicity) {
    return { status: "apply", timezone: requestedTimezone };
  }
  const decision = decideAutomaticTimezoneChange(
    now,
    { timezone: row.timezone, dayRolloverHour: nextDayRolloverHour },
    requestedTimezone,
  );
  switch (decision.status) {
    case "apply":
      return { status: "apply", timezone: decision.timezone };
    case "wait":
    case "unchanged":
    case "invalid":
      return { status: decision.status };
    default: {
      const exhaustive: never = decision;
      throw new Error(`Unhandled automatic timezone decision: ${String(exhaustive)}`);
    }
  }
}

export function applyOnlineCollectionPreferences(
  ctx: CommandExecutionContext,
  payload: OnlineCollectionPreferencesPayload,
): string[] {
  const row = loadCollectionPreferenceRow(ctx);
  if (payload.automaticUpdate) {
    return commitPreferenceTransition(
      ctx,
      planAutomaticFollowTransition(ctx.now, row, payload.timezone),
    );
  }

  const updates: CollectionPreferenceUpdates = {};
  let timezoneChange: TimezoneChangeRecord | undefined;

  if (payload.timezone !== undefined) {
    const resolved = resolveRequestedTimezone(ctx.now, row, {
      requestedTimezone: payload.timezone,
      enforceAutomaticMonotonicity:
        payload.timezoneAutomatic === true && !row.timezoneAwaitingChoice,
      nextDayRolloverHour: payload.dayRolloverHour ?? row.dayRolloverHour,
    });
    if (resolved.status === "apply") {
      updates.timezone = resolved.timezone;
      updates.timezoneAwaitingChoice = false;
      timezoneChange = ctx.serverTimezoneMove
        ? { by: "server-move", timezone: resolved.timezone }
        : { by: "user" };
    } else if (resolved.status === "wait") {
      timezoneChange = {
        by: "automatic-deferred",
        from: row.timezone,
        timezone: payload.timezone,
      };
    }
  }
  if (payload.timezoneAutomatic !== undefined) {
    updates.timezoneAutomatic = payload.timezoneAutomatic;
  }
  if (payload.dayRolloverHour !== undefined) {
    updates.dayRolloverHour = payload.dayRolloverHour;
  }
  if (payload.trashRetentionDays !== undefined) {
    updates.trashRetentionDays = payload.trashRetentionDays;
  }
  if (payload.unusedMediaCleanupEnabled !== undefined) {
    updates.unusedMediaCleanupEnabled = payload.unusedMediaCleanupEnabled;
  }
  if (payload.unusedMediaCleanupHour !== undefined) {
    updates.unusedMediaCleanupHour = payload.unusedMediaCleanupHour;
  }
  if (payload.unusedMediaGraceHours !== undefined) {
    updates.unusedMediaGraceHours = payload.unusedMediaGraceHours;
  }
  if (payload.uiPreferences !== undefined) {
    const rawCurrent = parseJsonSafe<Record<string, unknown>>(row.uiPreferencesJson, {});
    const currentNormalized = normalizeCollectionUiPreferences(rawCurrent);
    updates.uiPreferencesJson = JSON.stringify({
      ...rawCurrent,
      browser: {
        ...currentNormalized.browser,
        ...(payload.uiPreferences.browser ?? {}),
      },
      study: {
        ...currentNormalized.study,
        ...(payload.uiPreferences.study ?? {}),
      },
    });
  }

  return commitPreferenceTransition(ctx, {
    updates,
    replicaChanges: {
      collection: true,
      ...(timezoneChange ? { timezoneChange } : {}),
    },
  });
}

export function applyOfflineCollectionPreferences(
  ctx: CommandExecutionContext,
  change: OfflineCollectionPreferencesChange,
  dependsOn: readonly string[],
): string[] {
  const row = loadCollectionPreferenceRow(ctx);
  if (change.automatic) {
    return commitPreferenceTransition(
      ctx,
      planAutomaticFollowTransition(ctx.now, row, change.after.timezone, {
        from: change.before.timezone,
        timezone: change.after.timezone,
      }),
    );
  }

  const timezoneMovedWithoutUser =
    row.timezone !== change.before.timezone &&
    timezoneMovedWithoutUserSinceCheckpoint(ctx, {
      device: change.before.timezone,
      current: row.timezone,
      dependsOn,
    });
  const merge = mergeOfflineCollectionPreferences(change.before, change.after, row, {
    timezoneMovedWithoutUser,
  });
  if (!merge.ok) {
    throw new CommandExecutionError(
      "OFFLINE_SETTINGS_CONFLICT",
      `Study Day settings changed on the Instance (${merge.fields.join(", ")}).`,
    );
  }

  const updates: CollectionPreferenceUpdates = {};
  if (merge.changes.timezoneAutomatic !== undefined) {
    updates.timezoneAutomatic = merge.changes.timezoneAutomatic;
  }
  if (merge.changes.dayRolloverHour !== undefined) {
    updates.dayRolloverHour = merge.changes.dayRolloverHour;
  }

  const requestedTimezone =
    merge.changes.timezone ?? (row.timezoneAwaitingChoice ? row.timezone : undefined);
  const enforceAutomaticMonotonicity =
    !row.timezoneAwaitingChoice && change.after.timezoneAutomatic === true;
  const nextDayRolloverHour = merge.changes.dayRolloverHour ?? row.dayRolloverHour;
  let timezoneChange: TimezoneChangeRecord | undefined;

  if (requestedTimezone !== undefined) {
    const resolved = resolveRequestedTimezone(ctx.now, row, {
      requestedTimezone,
      enforceAutomaticMonotonicity,
      nextDayRolloverHour,
    });
    if (resolved.status === "apply") {
      updates.timezone = resolved.timezone;
      updates.timezoneAwaitingChoice = false;
      timezoneChange = { by: "user" };
    } else if (
      resolved.status === "wait" ||
      (resolved.status === "unchanged" && change.before.timezone !== change.after.timezone)
    ) {
      timezoneChange = {
        by: "automatic-deferred",
        from: change.before.timezone,
        timezone: change.after.timezone,
      };
    }
  }

  const hasUpdates = Object.keys(updates).length > 0;
  return commitPreferenceTransition(ctx, {
    updates,
    replicaChanges: {
      ...(hasUpdates ? { collection: true } : {}),
      ...(timezoneChange ? { timezoneChange } : {}),
    },
  });
}
