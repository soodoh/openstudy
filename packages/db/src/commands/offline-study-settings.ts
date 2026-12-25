import {
  mergeOfflineCollectionPreferences,
  mergeOfflineDeckPresetSettings,
  mergeOfflineDeckSettings,
  type OfflineSettingsMerge,
  type OfflineStudySettingsChange,
  pinsFixedTimezone,
  sameSettingsValue,
} from "@openstudy/domain";
import { and, eq, inArray } from "drizzle-orm";
import {
  requireVerifiedDependencies,
  timezoneMovedWithoutUserSinceCheckpoint,
} from "../replica-history";
import { mapCollectionRow, mapDeckPresetRow, mapDeckRow } from "../row-mappers";
import { collections, deckPresets, decks } from "../schema";
import {
  applyAutomaticTimezoneUpdate,
  collectionPresetCommandHandlers,
} from "./collection-presets";
import { deckCommandHandlers } from "./decks";
import {
  type CommandExecutionContext,
  CommandExecutionError,
  type CommandHandlerMap,
  collectDeckSubtreeIds,
} from "./shared";

function conflict(message: string): never {
  throw new CommandExecutionError("OFFLINE_SETTINGS_CONFLICT", message);
}

function merged<T>(result: OfflineSettingsMerge<T>, subject: string): Partial<T> {
  if (!result.ok) {
    conflict(`${subject} changed on the Instance (${result.fields.join(", ")}).`);
  }
  return result.changes;
}

function loadPreset({ connection, collectionId }: CommandExecutionContext, id: string) {
  const row = connection.db
    .select()
    .from(deckPresets)
    .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.id, id)))
    .get();
  return row ? mapDeckPresetRow(row) : null;
}

function loadDeck({ connection, collectionId }: CommandExecutionContext, id: string) {
  const row = connection.db
    .select()
    .from(decks)
    .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
    .get();
  return row ? mapDeckRow(row) : null;
}

const presetHandlers = collectionPresetCommandHandlers;

/** Checks offline preconditions, then delegates the write to the online command handler. */
function applyChange(
  ctx: CommandExecutionContext,
  change: OfflineStudySettingsChange,
  dependsOn: readonly string[],
): string[] {
  const unchanged = (ids: string[]) => {
    ctx.recordReplicaChanges({});
    return ids;
  };
  switch (change.kind) {
    case "collection_preferences": {
      const row = ctx.connection.db
        .select()
        .from(collections)
        .where(eq(collections.id, ctx.collectionId))
        .get();
      if (!row) throw new CommandExecutionError("COLLECTION_NOT_FOUND", "Collection not found.");
      const current = mapCollectionRow(row);
      if (change.automatic) {
        if (applyAutomaticTimezoneUpdate(ctx, change.after.timezone, row) !== "applied") {
          // Record the device's queued target so ratings queued after this automatic change still
          // verify on their recorded Study Day even when the Instance keeps another zone or moves
          // automatically again before those ratings upload.
          ctx.recordReplicaChanges({
            timezoneChange: {
              by: "automatic-deferred",
              from: change.before.timezone,
              timezone: change.after.timezone,
            },
          });
        }
        return [ctx.collectionId];
      }
      const serverMovedWithoutUser =
        current.timezone !== change.before.timezone &&
        timezoneMovedWithoutUserSinceCheckpoint(ctx, {
          device: change.before.timezone,
          current: current.timezone,
          dependsOn,
        });
      const merges = merged(
        mergeOfflineCollectionPreferences(
          change.before,
          change.after,
          serverMovedWithoutUser ? { ...current, timezone: change.before.timezone } : current,
        ),
        "Study Day settings",
      );
      const pinningAfterNonUserMove =
        serverMovedWithoutUser &&
        pinsFixedTimezone(change.before, change.after) &&
        current.timezone !== change.after.timezone;
      // The form always shows a time zone, so saving any of it chooses that one.
      const changes = {
        ...(row.timezoneAwaitingChoice ? { timezone: current.timezone } : {}),
        ...merges,
        ...(pinningAfterNonUserMove ? { timezone: change.after.timezone } : {}),
      };
      if (!Object.keys(changes).length) return unchanged([ctx.collectionId]);
      // Always enforce automatic Study Day monotonicity when the device enables/keeps Automatic
      // alongside a timezone change, even if another device already enabled Automatic.
      const payload =
        change.after.timezoneAutomatic === true && changes.timezone !== undefined
          ? { ...changes, timezoneAutomatic: true }
          : changes;
      const ids = presetHandlers["collection.update_preferences"](ctx, payload);
      if (
        change.after.timezoneAutomatic === true &&
        !row.timezoneAwaitingChoice &&
        payload.timezone === current.timezone &&
        change.before.timezone !== change.after.timezone
      ) {
        ctx.recordReplicaChanges({
          collection: true,
          timezoneChange: {
            by: "automatic-deferred",
            from: change.before.timezone,
            timezone: change.after.timezone,
          },
        });
      }
      return ids;
    }
    case "deck_preset_create":
      return presetHandlers["deck_preset.create"](ctx, { id: change.presetId, ...change.after });
    case "deck_preset_update": {
      const current = loadPreset(ctx, change.presetId);
      if (!current) conflict("This Deck Preset was deleted on the Instance.");
      const changes = merged(
        mergeOfflineDeckPresetSettings(change.before, change.after, current),
        "This Deck Preset",
      );
      if (!Object.keys(changes).length) return unchanged([change.presetId]);
      return presetHandlers["deck_preset.update"](ctx, { id: change.presetId, ...changes });
    }
    case "deck_preset_delete": {
      const current = loadPreset(ctx, change.presetId);
      if (!current) return unchanged([change.presetId]);
      if (
        !sameSettingsValue(
          { name: current.name, config: current.config },
          { name: change.before.name, config: change.before.config },
        )
      ) {
        conflict("This Deck Preset changed on the Instance after it was deleted on this device.");
      }
      const expected = new Set(change.reassignedDeckIds);
      const assigned = ctx.connection.db
        .select({ id: decks.id })
        .from(decks)
        .where(and(eq(decks.collectionId, ctx.collectionId), eq(decks.presetId, change.presetId)))
        .all();
      if (assigned.some(({ id }) => !expected.has(id))) {
        conflict("Another Deck was assigned to this Deck Preset on the Instance.");
      }
      return presetHandlers["deck_preset.delete"](ctx, { id: change.presetId });
    }
    case "deck_settings": {
      const current = loadDeck(ctx, change.deckId);
      if (!current) conflict("This Deck is no longer available on the Instance.");
      const changes = merged(
        mergeOfflineDeckSettings(change.before, change.after, current),
        "This Deck's settings",
      );
      if (changes.presetId !== undefined && !loadPreset(ctx, changes.presetId)) {
        conflict("The assigned Deck Preset was deleted on the Instance.");
      }
      if (!Object.keys(changes).length) return unchanged([change.deckId]);
      return deckCommandHandlers["deck.update"](ctx, { id: change.deckId, ...changes });
    }
    case "deck_preset_apply_to_subdecks": {
      const target = loadDeck(ctx, change.deckId);
      if (!target || target.trashedAt !== null) {
        conflict("This Deck is no longer available on the Instance.");
      }
      if (!loadPreset(ctx, change.presetId)) {
        conflict("The selected Deck Preset was deleted on the Instance.");
      }
      const subtree = collectDeckSubtreeIds(ctx, change.deckId, { activeOnly: true });
      const expected = Object.keys(change.before);
      if (
        subtree.length !== expected.length ||
        subtree.some((id) => !Object.hasOwn(change.before, id))
      ) {
        conflict("This Deck's subdecks changed on the Instance.");
      }
      const assigned = ctx.connection.db
        .select({ id: decks.id, presetId: decks.presetId })
        .from(decks)
        .where(and(eq(decks.collectionId, ctx.collectionId), inArray(decks.id, subtree)))
        .all();
      if (
        assigned.some(
          ({ id, presetId }) => presetId !== change.before[id] && presetId !== change.presetId,
        )
      ) {
        conflict("A subdeck's Deck Preset changed on the Instance.");
      }
      return deckCommandHandlers["deck.apply_preset_to_subdecks"](ctx, {
        id: change.deckId,
        presetId: change.presetId,
      });
    }
    default: {
      const exhaustive: never = change;
      return exhaustive;
    }
  }
}

export const offlineStudySettingsHandlers: CommandHandlerMap<"study_settings.offline_change"> = {
  "study_settings.offline_change"(ctx, { change, dependsOn }) {
    if (ctx.baseRevision === null || ctx.baseRevision > ctx.currentRevision) {
      conflict("This change has an invalid Collection checkpoint.");
    }
    requireVerifiedDependencies(ctx, dependsOn);
    return applyChange(ctx, change, dependsOn);
  },
};
