import { type DomainCommand, normalizeDeckSegment, wouldCreateDeckCycle } from "@openstudy/domain";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { cards, deckPresets, decks, notes } from "../schema";
import { type CommandExecutionContext, CommandExecutionError } from "./shared";

export type DeckCommand = Extract<
  DomainCommand,
  {
    type:
      | "deck.create"
      | "deck.rename"
      | "deck.move"
      | "deck.update"
      | "deck.trash"
      | "deck.restore";
  }
>;

function collectDeckSubtreeIds(ctx: CommandExecutionContext, rootDeckId: string): string[] {
  const { connection, collectionId } = ctx;
  const allDecks = connection.db
    .select({ id: decks.id, parentDeckId: decks.parentDeckId })
    .from(decks)
    .where(eq(decks.collectionId, collectionId))
    .all();

  const childrenByParent = new Map<string, string[]>();
  for (const deck of allDecks) {
    if (deck.parentDeckId) {
      const list = childrenByParent.get(deck.parentDeckId);
      if (list) {
        list.push(deck.id);
      } else {
        childrenByParent.set(deck.parentDeckId, [deck.id]);
      }
    }
  }

  const visited = new Set<string>([rootDeckId]);
  const queue = [rootDeckId];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) continue;
    for (const childId of childrenByParent.get(current) ?? []) {
      if (!visited.has(childId)) {
        visited.add(childId);
        queue.push(childId);
      }
    }
  }
  return [...visited];
}

export function applyDeckCommand(ctx: CommandExecutionContext, command: DeckCommand): string[] {
  const { connection, collectionId, now } = ctx;

  switch (command.type) {
    case "deck.create": {
      const { id, parentDeckId, name, presetId, overrides } = command.payload;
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
      return [id];
    }

    case "deck.rename": {
      const { id, name } = command.payload;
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
      return [id];
    }

    case "deck.move": {
      const { id, parentDeckId } = command.payload;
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
      return [id];
    }

    case "deck.update": {
      const { id, presetId, overrides } = command.payload;
      const target = connection.db
        .select({ id: decks.id })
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
        updates.overridesJson = JSON.stringify(overrides);
      }
      connection.db
        .update(decks)
        .set(updates)
        .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
        .run();
      return [id];
    }

    case "deck.trash": {
      const { id } = command.payload;
      const target = connection.db
        .select({ id: decks.id, isDefault: decks.isDefault })
        .from(decks)
        .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
        .get();
      if (!target) {
        throw new CommandExecutionError("ENTITY_NOT_FOUND", `Deck "${id}" not found.`);
      }
      if (target.isDefault) {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          "Cannot trash the Collection's Default Deck.",
        );
      }

      const subtreeIds = collectDeckSubtreeIds(ctx, id);
      const defaultInSubtree = connection.db
        .select({ id: decks.id })
        .from(decks)
        .where(
          and(
            eq(decks.collectionId, collectionId),
            eq(decks.isDefault, true),
            inArray(decks.id, subtreeIds),
          ),
        )
        .get();
      if (defaultInSubtree) {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          "Cannot trash a Deck subtree containing the Default Deck.",
        );
      }

      connection.db
        .update(decks)
        .set({ trashedAt: now, updatedAt: now })
        .where(and(eq(decks.collectionId, collectionId), inArray(decks.id, subtreeIds)))
        .run();

      const affectedCards = connection.db
        .select({ id: cards.id, noteId: cards.noteId })
        .from(cards)
        .where(
          and(
            eq(cards.collectionId, collectionId),
            inArray(cards.deckId, subtreeIds),
            isNull(cards.trashedAt),
          ),
        )
        .all();

      if (affectedCards.length > 0) {
        connection.db
          .update(cards)
          .set({ trashedAt: now, updatedAt: now })
          .where(
            and(
              eq(cards.collectionId, collectionId),
              inArray(
                cards.id,
                affectedCards.map((c) => c.id),
              ),
            ),
          )
          .run();

        // ADR-0005: keep Notes active when surviving sibling Cards exist outside the trashed subtree
        const affectedNoteIds = [...new Set(affectedCards.map((c) => c.noteId))];
        for (const noteId of affectedNoteIds) {
          const survivingSibling = connection.db
            .select({ id: cards.id })
            .from(cards)
            .where(
              and(
                eq(cards.collectionId, collectionId),
                eq(cards.noteId, noteId),
                isNull(cards.trashedAt),
              ),
            )
            .get();
          if (!survivingSibling) {
            connection.db
              .update(notes)
              .set({ trashedAt: now, updatedAt: now })
              .where(and(eq(notes.collectionId, collectionId), eq(notes.id, noteId)))
              .run();
          }
        }
      }

      return subtreeIds;
    }

    case "deck.restore": {
      const { id } = command.payload;
      const target = connection.db
        .select({ id: decks.id, parentDeckId: decks.parentDeckId })
        .from(decks)
        .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
        .get();
      if (!target) {
        throw new CommandExecutionError("ENTITY_NOT_FOUND", `Deck "${id}" not found.`);
      }

      let nextParentId = target.parentDeckId;
      if (nextParentId !== null) {
        const parent = connection.db
          .select({ trashedAt: decks.trashedAt })
          .from(decks)
          .where(and(eq(decks.collectionId, collectionId), eq(decks.id, nextParentId)))
          .get();
        if (!parent || parent.trashedAt !== null) {
          nextParentId = null;
        }
      }

      const subtreeIds = collectDeckSubtreeIds(ctx, id);
      connection.db
        .update(decks)
        .set({ trashedAt: null, updatedAt: now })
        .where(and(eq(decks.collectionId, collectionId), inArray(decks.id, subtreeIds)))
        .run();

      if (nextParentId !== target.parentDeckId) {
        connection.db
          .update(decks)
          .set({ parentDeckId: nextParentId, updatedAt: now })
          .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
          .run();
      }

      return subtreeIds;
    }
  }
}
