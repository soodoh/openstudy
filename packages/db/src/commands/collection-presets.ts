import type { DomainCommand } from "@openstudy/domain";
import { and, eq } from "drizzle-orm";
import { collections, deckPresets, decks } from "../schema";
import { type CommandExecutionContext, CommandExecutionError } from "./shared";

export type CollectionPresetCommand = Extract<
  DomainCommand,
  {
    type:
      | "collection.update_preferences"
      | "deck_preset.create"
      | "deck_preset.update"
      | "deck_preset.delete";
  }
>;

export function applyCollectionPresetCommand(
  ctx: CommandExecutionContext,
  command: CollectionPresetCommand,
): string[] {
  const { connection, collectionId, now } = ctx;

  switch (command.type) {
    case "collection.update_preferences": {
      const updates: { timezone?: string; dayRolloverHour?: number; updatedAt: number } = {
        updatedAt: now,
      };
      if (command.payload.timezone !== undefined) {
        updates.timezone = command.payload.timezone;
      }
      if (command.payload.dayRolloverHour !== undefined) {
        updates.dayRolloverHour = command.payload.dayRolloverHour;
      }
      connection.db.update(collections).set(updates).where(eq(collections.id, collectionId)).run();
      return [collectionId];
    }

    case "deck_preset.create": {
      const { id, name, config } = command.payload;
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
    }

    case "deck_preset.update": {
      const { id, name, config } = command.payload;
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
    }

    case "deck_preset.delete": {
      const { id } = command.payload;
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
    }
  }
}
