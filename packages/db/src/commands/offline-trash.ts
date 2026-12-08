import { type OfflineTrashChange, trashChangeTarget } from "@openstudy/domain";
import { type OfflineBaseEntity, openOfflineBase } from "../replica-history";
import { sqliteTrashRows } from "../trash-rows";
import { deckCommandHandlers } from "./decks";
import { noteCommandHandlers } from "./notes";
import {
  type CommandExecutionContext,
  CommandExecutionError,
  type CommandHandlerMap,
} from "./shared";
import { trashCommandHandlers } from "./trash";

const changeTarget = {
  trash_card: { entity: "card", trash: true },
  trash_deck: { entity: "deck", trash: true },
  restore_note: { entity: "note", trash: false },
  restore_card: { entity: "card", trash: false },
  restore_deck: { entity: "deck", trash: false },
} as const satisfies Record<
  OfflineTrashChange["kind"],
  { readonly entity: OfflineBaseEntity; readonly trash: boolean }
>;

const entityLabel = { note: "Note", card: "Card", deck: "Deck" } satisfies Record<
  OfflineBaseEntity,
  string
>;

function conflict(message: string): never {
  throw new CommandExecutionError("OFFLINE_TRASH_CONFLICT", message);
}

/** Run the online command so its invariants and replica changes apply unchanged. */
function applyOnline(ctx: CommandExecutionContext, change: OfflineTrashChange): string[] {
  switch (change.kind) {
    case "trash_card":
      return trashCommandHandlers["card.trash"](ctx, { id: change.id });
    case "restore_card":
      return trashCommandHandlers["card.restore"](ctx, {
        id: change.id,
        ...(change.targetDeckId ? { targetDeckId: change.targetDeckId } : {}),
      });
    case "restore_note":
      return noteCommandHandlers["note.restore"](ctx, {
        id: change.id,
        ...(change.targetDeckId ? { targetDeckId: change.targetDeckId } : {}),
      });
    case "trash_deck":
      return deckCommandHandlers["deck.trash"](ctx, { id: change.id });
    case "restore_deck":
      return deckCommandHandlers["deck.restore"](ctx, { id: change.id });
    default: {
      const exhaustive: never = change;
      return exhaustive;
    }
  }
}

export const offlineTrashHandlers: CommandHandlerMap<"trash.offline_change"> = {
  "trash.offline_change"(ctx, { change, dependsOn }) {
    const base = openOfflineBase(ctx, dependsOn);
    const { entity, trash } = changeTarget[change.kind];
    const label = entityLabel[entity];
    const target = trashChangeTarget(sqliteTrashRows(ctx), change);
    // A purge is final: never recreate the entity from the device's copy.
    if (target === "missing") conflict(`This ${label} was permanently deleted on the Instance.`);
    if (base.changedExternally(entity, change.id)) {
      conflict(
        trash
          ? `This ${label} changed on the Instance before it could be moved to Trash.`
          : `This ${label} changed on the Instance before it could be restored.`,
      );
    }
    if (target !== "ready") {
      conflict(
        trash
          ? `This ${label} is already in Trash on the Instance.`
          : `This ${label} can no longer be restored from Trash.`,
      );
    }
    try {
      return applyOnline(ctx, change);
    } catch (error) {
      if (
        error instanceof CommandExecutionError &&
        (error.code === "ENTITY_NOT_FOUND" || error.code === "INVARIANT_VIOLATION")
      ) {
        conflict(error.message);
      }
      throw error;
    }
  },
};
