import { DEFAULT_FILTERED_DECK_CRAM_DELAYS, type FilteredDeckFilter } from "@openstudy/domain";
import { and, eq } from "drizzle-orm";
import { selectFilteredDeckCardsForBuild } from "../filtered-deck-queries";
import { mapFilteredDeckRow } from "../row-mappers";
import { cards, filteredDecks } from "../schema";
import {
  type CommandExecutionContext,
  CommandExecutionError,
  type CommandHandlerMap,
} from "./shared";

function emptyFilteredDeckCards(ctx: CommandExecutionContext, filteredDeckId: string): string[] {
  const { connection, collectionId, now } = ctx;
  const pulled = connection.db
    .select({ id: cards.id })
    .from(cards)
    .where(and(eq(cards.collectionId, collectionId), eq(cards.filteredDeckId, filteredDeckId)))
    .all();

  if (pulled.length === 0) {
    return [];
  }

  connection.db
    .update(cards)
    .set({
      filteredDeckId: null,
      filteredOrder: null,
      filteredCramDueAt: null,
      updatedAt: now,
    })
    .where(and(eq(cards.collectionId, collectionId), eq(cards.filteredDeckId, filteredDeckId)))
    .run();

  return pulled.map((row) => row.id);
}

function rebuildFilteredDeckCards(
  ctx: CommandExecutionContext,
  filteredDeckId: string,
  filters: readonly FilteredDeckFilter[],
): string[] {
  const { connection, collectionId, now } = ctx;

  // 1. Return any Cards currently pulled into THIS Filtered Deck back to their Home Decks
  emptyFilteredDeckCards(ctx, filteredDeckId);

  // 2. Evaluate the shared structured search engine with Filtered Deck exclusions & sort orders
  const selected = selectFilteredDeckCardsForBuild(connection, collectionId, {
    filters,
    excludeFilteredDeckId: null,
    randomSeed: `${filteredDeckId}:${now}`,
    now,
  });

  if (!selected.valid) {
    const firstErr = selected.filters.find((f) => !f.valid)?.diagnostics[0]?.message;
    throw new CommandExecutionError(
      "INVALID_COMMAND",
      firstErr ? `Invalid Filtered Deck search filter: ${firstErr}` : "Invalid search filter.",
    );
  }

  // 3. Assign orthogonal filteredDeckId / filteredOrder without mutating Home Deck or due dates
  for (let order = 0; order < selected.selectedCardIds.length; order += 1) {
    const cardId = selected.selectedCardIds[order];
    if (!cardId) continue;
    connection.db
      .update(cards)
      .set({
        filteredDeckId,
        filteredOrder: order,
        filteredCramDueAt: null,
        updatedAt: now,
      })
      .where(and(eq(cards.collectionId, collectionId), eq(cards.id, cardId)))
      .run();
  }

  connection.db
    .update(filteredDecks)
    .set({
      lastBuiltAt: now,
      updatedAt: now,
    })
    .where(and(eq(filteredDecks.collectionId, collectionId), eq(filteredDecks.id, filteredDeckId)))
    .run();

  return [...selected.selectedCardIds];
}

export const filteredDeckCommandHandlers: CommandHandlerMap<
  | "filtered_deck.create"
  | "filtered_deck.update"
  | "filtered_deck.build"
  | "filtered_deck.empty"
  | "filtered_deck.delete"
> = {
  "filtered_deck.create"(ctx, payload) {
    const { connection, collectionId, now } = ctx;
    const { id, name, filters, reschedule, cramDelays, buildNow } = payload;

    const existing = connection.db
      .select({ id: filteredDecks.id })
      .from(filteredDecks)
      .where(eq(filteredDecks.id, id))
      .get();
    if (existing) {
      throw new CommandExecutionError(
        "ENTITY_ALREADY_EXISTS",
        `Filtered Deck "${id}" already exists.`,
      );
    }

    const effectiveCramDelays = cramDelays ?? DEFAULT_FILTERED_DECK_CRAM_DELAYS;
    connection.db
      .insert(filteredDecks)
      .values({
        id,
        collectionId,
        name: name.trim(),
        filtersJson: JSON.stringify(filters),
        reschedule,
        cramDelaysJson: JSON.stringify(effectiveCramDelays),
        lastBuiltAt: null,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    const pulledIds = buildNow !== false ? rebuildFilteredDeckCards(ctx, id, filters) : [];
    return [id, ...pulledIds];
  },

  "filtered_deck.update"(ctx, payload) {
    const { connection, collectionId, now } = ctx;
    const { id, name, filters, reschedule, cramDelays, rebuildNow } = payload;

    const existingRow = connection.db
      .select()
      .from(filteredDecks)
      .where(and(eq(filteredDecks.collectionId, collectionId), eq(filteredDecks.id, id)))
      .get();
    if (!existingRow) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Filtered Deck "${id}" not found.`);
    }

    const existing = mapFilteredDeckRow(existingRow);
    const nextFilters = filters ?? existing.filters;
    const nextReschedule = reschedule ?? existing.reschedule;
    const nextCramDelays = cramDelays ?? existing.cramDelays;

    connection.db
      .update(filteredDecks)
      .set({
        name: name !== undefined ? name.trim() : existing.name,
        filtersJson: JSON.stringify(nextFilters),
        reschedule: nextReschedule,
        cramDelaysJson: JSON.stringify(nextCramDelays),
        updatedAt: now,
      })
      .where(and(eq(filteredDecks.collectionId, collectionId), eq(filteredDecks.id, id)))
      .run();

    const pulledIds = rebuildNow === true ? rebuildFilteredDeckCards(ctx, id, nextFilters) : [];
    return [id, ...pulledIds];
  },

  "filtered_deck.build"(ctx, payload) {
    const { connection, collectionId } = ctx;
    const { id } = payload;

    const existingRow = connection.db
      .select()
      .from(filteredDecks)
      .where(and(eq(filteredDecks.collectionId, collectionId), eq(filteredDecks.id, id)))
      .get();
    if (!existingRow) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Filtered Deck "${id}" not found.`);
    }

    const existing = mapFilteredDeckRow(existingRow);
    const pulledIds = rebuildFilteredDeckCards(ctx, id, existing.filters);
    return [id, ...pulledIds];
  },

  "filtered_deck.empty"(ctx, payload) {
    const { connection, collectionId, now } = ctx;
    const { id } = payload;

    const existingRow = connection.db
      .select({ id: filteredDecks.id })
      .from(filteredDecks)
      .where(and(eq(filteredDecks.collectionId, collectionId), eq(filteredDecks.id, id)))
      .get();
    if (!existingRow) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Filtered Deck "${id}" not found.`);
    }

    const returnedIds = emptyFilteredDeckCards(ctx, id);
    connection.db
      .update(filteredDecks)
      .set({ updatedAt: now })
      .where(and(eq(filteredDecks.collectionId, collectionId), eq(filteredDecks.id, id)))
      .run();

    return [id, ...returnedIds];
  },

  "filtered_deck.delete"(ctx, payload) {
    const { connection, collectionId } = ctx;
    const { id } = payload;

    const existingRow = connection.db
      .select({ id: filteredDecks.id })
      .from(filteredDecks)
      .where(and(eq(filteredDecks.collectionId, collectionId), eq(filteredDecks.id, id)))
      .get();
    if (!existingRow) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Filtered Deck "${id}" not found.`);
    }

    const returnedIds = emptyFilteredDeckCards(ctx, id);
    connection.db
      .delete(filteredDecks)
      .where(and(eq(filteredDecks.collectionId, collectionId), eq(filteredDecks.id, id)))
      .run();

    return [id, ...returnedIds];
  },
};
