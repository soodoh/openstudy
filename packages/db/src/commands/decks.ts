import {
  type DeckOverrides,
  mergeDeckOverrides,
  normalizeDeckSegment,
  wouldCreateDeckCycle,
} from "@openstudy/domain";
import { and, eq, gte, inArray, isNotNull, isNull } from "drizzle-orm";
import { computeStudyDay } from "../deck-counts";
import { parseJsonSafe } from "../row-mappers";
import { cards, collections, deckPresets, decks } from "../schema";
import { runTrashChange } from "../trash-rows";
import { CommandExecutionError, type CommandHandlerMap, collectDeckSubtreeIds } from "./shared";

export const deckCommandHandlers: CommandHandlerMap<
  | "deck.create"
  | "deck.rename"
  | "deck.move"
  | "deck.update"
  | "deck.apply_preset_to_subdecks"
  | "deck.unbury"
  | "deck.trash"
  | "deck.restore"
> = {
  "deck.create"({ connection, collectionId, now, recordReplicaChanges }, payload) {
    const { id, parentDeckId, name, presetId, overrides } = payload;
    const normalizedName = normalizeDeckSegment(name);
    if (!normalizedName) {
      throw new CommandExecutionError("INVALID_COMMAND", "Invalid Deck name.");
    }
    const existing = connection.db
      .select({ id: decks.id })
      .from(decks)
      .where(eq(decks.id, id))
      .get();
    if (existing) {
      throw new CommandExecutionError("ENTITY_ALREADY_EXISTS", `Deck "${id}" already exists.`);
    }
    const preset = connection.db
      .select({ id: deckPresets.id })
      .from(deckPresets)
      .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.id, presetId)))
      .get();
    if (!preset) {
      throw new CommandExecutionError(
        "ENTITY_NOT_FOUND",
        `Deck Preset "${presetId}" not found in Collection.`,
      );
    }
    if (parentDeckId !== null) {
      const parent = connection.db
        .select({ id: decks.id, trashedAt: decks.trashedAt })
        .from(decks)
        .where(and(eq(decks.collectionId, collectionId), eq(decks.id, parentDeckId)))
        .get();
      if (!parent) {
        throw new CommandExecutionError(
          "ENTITY_NOT_FOUND",
          `Parent Deck "${parentDeckId}" not found in Collection.`,
        );
      }
      if (parent.trashedAt !== null) {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          "Cannot create a subdeck under a trashed Deck.",
        );
      }
    }

    connection.db
      .insert(decks)
      .values({
        id,
        collectionId,
        parentDeckId,
        name: normalizedName,
        presetId,
        isDefault: false,
        overridesJson: JSON.stringify(overrides ?? {}),
        trashedAt: null,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    recordReplicaChanges({ deckIds: [id] });
    return [id];
  },

  "deck.rename"({ connection, collectionId, now, recordReplicaChanges }, payload) {
    const { id, name } = payload;
    const normalizedName = normalizeDeckSegment(name);
    if (!normalizedName) {
      throw new CommandExecutionError("INVALID_COMMAND", "Invalid Deck name.");
    }
    const target = connection.db
      .select({ id: decks.id })
      .from(decks)
      .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
      .get();
    if (!target) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Deck "${id}" not found.`);
    }
    connection.db
      .update(decks)
      .set({ name: normalizedName, updatedAt: now })
      .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
      .run();
    recordReplicaChanges({ deckIds: [id] });
    return [id];
  },

  "deck.move"({ connection, collectionId, now, recordReplicaChanges }, payload) {
    const { id, parentDeckId } = payload;
    const allDecks = connection.db
      .select({ id: decks.id, parentDeckId: decks.parentDeckId, trashedAt: decks.trashedAt })
      .from(decks)
      .where(eq(decks.collectionId, collectionId))
      .all();

    const byId = new Map(allDecks.map((d) => [d.id, d]));
    if (!byId.has(id)) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Deck "${id}" not found.`);
    }
    if (parentDeckId !== null) {
      const parent = byId.get(parentDeckId);
      if (!parent) {
        throw new CommandExecutionError(
          "ENTITY_NOT_FOUND",
          `Parent Deck "${parentDeckId}" not found in Collection.`,
        );
      }
      if (parent.trashedAt !== null) {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          "Cannot move a Deck under a trashed Deck.",
        );
      }
    }
    if (wouldCreateDeckCycle(id, parentDeckId, byId)) {
      throw new CommandExecutionError(
        "INVARIANT_VIOLATION",
        "Moving a Deck under itself or one of its descendants would create a cycle.",
      );
    }

    connection.db
      .update(decks)
      .set({ parentDeckId, updatedAt: now })
      .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
      .run();
    recordReplicaChanges({ deckIds: [id] });
    return [id];
  },

  "deck.update"({ connection, collectionId, now, recordReplicaChanges }, payload) {
    const { id, presetId, overrides } = payload;
    const target = connection.db
      .select({ id: decks.id, overridesJson: decks.overridesJson })
      .from(decks)
      .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
      .get();
    if (!target) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Deck "${id}" not found.`);
    }
    const updates: { presetId?: string; overridesJson?: string; updatedAt: number } = {
      updatedAt: now,
    };
    if (presetId !== undefined) {
      const preset = connection.db
        .select({ id: deckPresets.id })
        .from(deckPresets)
        .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.id, presetId)))
        .get();
      if (!preset) {
        throw new CommandExecutionError(
          "ENTITY_NOT_FOUND",
          `Deck Preset "${presetId}" not found in Collection.`,
        );
      }
      updates.presetId = presetId;
    }
    if (overrides !== undefined) {
      const existingOverrides = parseJsonSafe<DeckOverrides>(target.overridesJson, {});
      const mergedOverrides = mergeDeckOverrides(existingOverrides, overrides);
      updates.overridesJson = JSON.stringify(mergedOverrides);
    }
    connection.db
      .update(decks)
      .set(updates)
      .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
      .run();
    recordReplicaChanges({ deckIds: [id] });
    return [id];
  },

  "deck.apply_preset_to_subdecks"(ctx, payload) {
    const { connection, collectionId, now } = ctx;
    const { id, presetId } = payload;
    const target = connection.db
      .select({ id: decks.id, trashedAt: decks.trashedAt })
      .from(decks)
      .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
      .get();
    if (!target || target.trashedAt !== null) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Active Deck "${id}" not found.`);
    }

    const preset = connection.db
      .select({ id: deckPresets.id })
      .from(deckPresets)
      .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.id, presetId)))
      .get();
    if (!preset) {
      throw new CommandExecutionError(
        "ENTITY_NOT_FOUND",
        `Deck Preset "${presetId}" not found in Collection.`,
      );
    }

    // Collect only active Decks in target's subtree (never traversing into trashed subdecks)
    const activeSubtreeIds = collectDeckSubtreeIds(ctx, id, { activeOnly: true });

    connection.db
      .update(decks)
      .set({ presetId, updatedAt: now })
      .where(and(eq(decks.collectionId, collectionId), inArray(decks.id, activeSubtreeIds)))
      .run();
    ctx.recordReplicaChanges({ deckIds: activeSubtreeIds });

    return activeSubtreeIds;
  },

  "deck.unbury"(ctx, payload) {
    const { connection, collectionId, now } = ctx;
    const { id } = payload;
    const target = connection.db
      .select({ id: decks.id, trashedAt: decks.trashedAt })
      .from(decks)
      .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
      .get();
    if (!target || target.trashedAt !== null) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Active Deck "${id}" not found.`);
    }

    const col = connection.db
      .select({ timezone: collections.timezone, dayRolloverHour: collections.dayRolloverHour })
      .from(collections)
      .where(eq(collections.id, collectionId))
      .get();
    const currentStudyDay = computeStudyDay(now, col?.timezone, col?.dayRolloverHour);

    const activeSubtreeIds = collectDeckSubtreeIds(ctx, id, { activeOnly: true });
    const buriedCards = connection.db
      .select({ id: cards.id })
      .from(cards)
      .where(
        and(
          eq(cards.collectionId, collectionId),
          inArray(cards.deckId, activeSubtreeIds),
          isNull(cards.trashedAt),
          eq(cards.suspended, false),
          isNull(cards.filteredDeckId),
          isNotNull(cards.buriedUntilDay),
          gte(cards.buriedUntilDay, currentStudyDay),
        ),
      )
      .all();

    if (buriedCards.length === 0) {
      ctx.recordReplicaChanges({});
      return [];
    }

    const unburiedCardIds = buriedCards.map((row) => row.id);
    connection.db
      .update(cards)
      .set({
        buriedUntilDay: null,
        buryKind: null,
        updatedAt: now,
      })
      .where(and(eq(cards.collectionId, collectionId), inArray(cards.id, unburiedCardIds)))
      .run();
    ctx.recordReplicaChanges({ cardIds: unburiedCardIds });

    return unburiedCardIds;
  },

  "deck.trash"(ctx, { id }) {
    return runTrashChange(ctx, { kind: "trash_deck", id }).decks.map((deck) => deck.id);
  },

  "deck.restore"(ctx, { id }) {
    const patch = runTrashChange(ctx, { kind: "restore_deck", id });
    return [...patch.decks.map((deck) => deck.id), ...patch.cards.map((card) => card.id)];
  },
};
