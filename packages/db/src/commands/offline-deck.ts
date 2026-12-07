import { wouldCreateDeckCycle } from "@openstudy/domain";
import { and, eq, inArray } from "drizzle-orm";
import { commandReceipts, deckPresets, decks } from "../schema";
import { deckCommandHandlers } from "./decks";
import { CommandExecutionError, type CommandHandlerMap } from "./shared";

function conflict(message: string): never {
  throw new CommandExecutionError("OFFLINE_DECK_CONFLICT", message);
}

/**
 * Applies one offline Deck hierarchy change through the online Deck commands after
 * checking the device's saved value, so a concurrent change is surfaced instead of
 * overwritten. A move changes one row; its subtree follows in the same transaction.
 */
export const offlineDeckHandlers: CommandHandlerMap<"deck.offline_change"> = {
  "deck.offline_change"(ctx, { id, change, dependsOn }) {
    const { connection, collectionId, baseRevision, currentRevision } = ctx;
    if (baseRevision === null || baseRevision > currentRevision) {
      throw new CommandExecutionError(
        "STALE_BASE_REVISION",
        "The offline Collection checkpoint is no longer valid.",
      );
    }
    if (
      dependsOn.length &&
      connection.db
        .select({ id: commandReceipts.operationId })
        .from(commandReceipts)
        .where(
          and(
            eq(commandReceipts.collectionId, collectionId),
            inArray(commandReceipts.operationId, [...dependsOn]),
          ),
        )
        .all().length !== dependsOn.length
    ) {
      throw new CommandExecutionError(
        "OFFLINE_DEPENDENCY_UNVERIFIED",
        "A required Pending Change has not been verified.",
      );
    }
    const rows = connection.db
      .select({
        id: decks.id,
        parentDeckId: decks.parentDeckId,
        name: decks.name,
        trashedAt: decks.trashedAt,
      })
      .from(decks)
      .where(eq(decks.collectionId, collectionId))
      .all();
    const byId = new Map(rows.map((row) => [row.id, row]));
    function requireActiveParent(parentDeckId: string | null) {
      if (parentDeckId === null) return;
      const parent = byId.get(parentDeckId);
      if (!parent || parent.trashedAt !== null)
        conflict("The parent Deck was deleted or moved to Trash on the Instance.");
    }

    switch (change.kind) {
      case "create": {
        const { parentDeckId, name, presetId } = change;
        requireActiveParent(parentDeckId);
        const preset = connection.db
          .select({ id: deckPresets.id })
          .from(deckPresets)
          .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.id, presetId)))
          .get();
        if (!preset) conflict("The Deck Preset for this Deck was deleted on the Instance.");
        return deckCommandHandlers["deck.create"](ctx, { id, parentDeckId, name, presetId });
      }
      case "rename": {
        const target = byId.get(id);
        if (!target || target.trashedAt !== null)
          conflict("This Deck was deleted or moved to Trash on the Instance.");
        if (target.name !== change.before && target.name !== change.name)
          conflict("This Deck was renamed on the Instance.");
        return deckCommandHandlers["deck.rename"](ctx, { id, name: change.name });
      }
      case "move": {
        const { parentDeckId } = change;
        const target = byId.get(id);
        if (!target || target.trashedAt !== null)
          conflict("This Deck was deleted or moved to Trash on the Instance.");
        if (target.parentDeckId !== change.before && target.parentDeckId !== parentDeckId)
          conflict("This Deck was moved on the Instance.");
        requireActiveParent(parentDeckId);
        if (wouldCreateDeckCycle(id, parentDeckId, byId))
          conflict("The new parent Deck is now inside this Deck on the Instance.");
        return deckCommandHandlers["deck.move"](ctx, { id, parentDeckId });
      }
      default: {
        const exhaustive: never = change;
        return exhaustive;
      }
    }
  },
};
