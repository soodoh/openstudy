import { and, eq } from "drizzle-orm";
import { collections, deckPresets, decks } from "../schema";
import { CommandExecutionError, type CommandHandlerMap } from "./shared";

export const collectionPresetCommandHandlers: CommandHandlerMap<
  | "collection.update_preferences"
  | "deck_preset.create"
  | "deck_preset.update"
  | "deck_preset.delete"
> = {
  "collection.update_preferences"({ connection, collectionId, now }, payload) {
    const updates: {
      timezone?: string;
      dayRolloverHour?: number;
      trashRetentionDays?: number;
      unusedMediaCleanupEnabled?: boolean;
      unusedMediaCleanupHour?: number;
      unusedMediaGraceHours?: number;
      updatedAt: number;
    } = {
      updatedAt: now,
    };
    if (payload.timezone !== undefined) {
      updates.timezone = payload.timezone;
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
    connection.db.update(collections).set(updates).where(eq(collections.id, collectionId)).run();
    return [collectionId];
  },

  "deck_preset.create"({ connection, collectionId, now }, payload) {
    const { id, name, config } = payload;
    const existing = connection.db
      .select({ id: deckPresets.id })
      .from(deckPresets)
      .where(eq(deckPresets.id, id))
      .get();
    if (existing) {
      throw new CommandExecutionError(
        "ENTITY_ALREADY_EXISTS",
        `Deck Preset "${id}" already exists.`,
      );
    }
    connection.db
      .insert(deckPresets)
      .values({
        id,
        collectionId,
        name: name.trim(),
        isDefault: false,
        configJson: JSON.stringify(config),
        createdAt: now,
        updatedAt: now,
      })
      .run();
    return [id];
  },

  "deck_preset.update"({ connection, collectionId, now }, payload) {
    const { id, name, config } = payload;
    const existing = connection.db
      .select({ id: deckPresets.id })
      .from(deckPresets)
      .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.id, id)))
      .get();
    if (!existing) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Deck Preset "${id}" not found.`);
    }
    const updates: { name?: string; configJson?: string; updatedAt: number } = { updatedAt: now };
    if (name !== undefined) {
      updates.name = name.trim();
    }
    if (config !== undefined) {
      updates.configJson = JSON.stringify(config);
    }
    connection.db
      .update(deckPresets)
      .set(updates)
      .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.id, id)))
      .run();
    return [id];
  },

  "deck_preset.delete"({ connection, collectionId, now }, payload) {
    const { id } = payload;
    const target = connection.db
      .select({ id: deckPresets.id, isDefault: deckPresets.isDefault })
      .from(deckPresets)
      .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.id, id)))
      .get();
    if (!target) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Deck Preset "${id}" not found.`);
    }
    if (target.isDefault) {
      throw new CommandExecutionError(
        "INVARIANT_VIOLATION",
        "Cannot delete the Collection's Default Deck Preset.",
      );
    }

    const defaultPreset = connection.db
      .select({ id: deckPresets.id })
      .from(deckPresets)
      .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.isDefault, true)))
      .get();
    if (!defaultPreset) {
      throw new CommandExecutionError(
        "INVARIANT_VIOLATION",
        "Collection is missing its Default Deck Preset.",
      );
    }

    // Reassign any Decks using this preset to the Collection's Default preset
    connection.db
      .update(decks)
      .set({ presetId: defaultPreset.id, updatedAt: now })
      .where(and(eq(decks.collectionId, collectionId), eq(decks.presetId, id)))
      .run();

    connection.db
      .delete(deckPresets)
      .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.id, id)))
      .run();

    return [id];
  },
};
