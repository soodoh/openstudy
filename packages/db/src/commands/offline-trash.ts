import type { DomainCommand, OfflineTrashChange } from "@openstudy/domain";
import { and, eq, inArray } from "drizzle-orm";
import { type ReplicaHistoryChange, readReplicaHistory } from "../collection-sync";
import { cards, commandReceipts, decks, notes } from "../schema";
import { deckCommandHandlers } from "./decks";
import { noteCommands } from "./notes";
import {
  type CommandExecutionContext,
  CommandExecutionError,
  type CommandHandlerMap,
} from "./shared";
import { trashCommandHandlers } from "./trash";

type TrashEntity = "note" | "card" | "deck";

const changeTarget = {
  trash_card: { entity: "card", trash: true },
  trash_deck: { entity: "deck", trash: true },
  restore_note: { entity: "note", trash: false },
  restore_card: { entity: "card", trash: false },
  restore_deck: { entity: "deck", trash: false },
} as const satisfies Record<
  OfflineTrashChange["kind"],
  { readonly entity: TrashEntity; readonly trash: boolean }
>;

const entityLabel = { note: "Note", card: "Card", deck: "Deck" } satisfies Record<
  TrashEntity,
  string
>;

/** Device-authored commands that a verified `dependsOn` receipt can account for. */
const offlineCommandTypes = new Set<DomainCommand["type"]>([
  "note.edit_field",
  "note.offline_change",
  "note.offline_author",
  "review.offline_rate",
  "review.offline_undo",
  "trash.offline_change",
  "deck.offline_change",
  "study_settings.offline_change",
]);

function conflict(message: string): never {
  throw new CommandExecutionError("OFFLINE_TRASH_CONFLICT", message);
}

function touchedIds(change: ReplicaHistoryChange, entity: TrashEntity): readonly string[] {
  switch (entity) {
    case "note":
      return change.noteIds;
    case "card":
      return change.cardIds;
    case "deck":
      return change.deckIds;
    default: {
      const exhaustive: never = entity;
      return exhaustive;
    }
  }
}

function loadTarget(
  { connection, collectionId }: CommandExecutionContext,
  entity: TrashEntity,
  id: string,
): { readonly trashedAt: number | null; readonly orphan: boolean } | undefined {
  switch (entity) {
    case "note": {
      const note = connection.db
        .select({ trashedAt: notes.trashedAt })
        .from(notes)
        .where(and(eq(notes.collectionId, collectionId), eq(notes.id, id)))
        .get();
      return note && { trashedAt: note.trashedAt, orphan: false };
    }
    case "card": {
      const card = connection.db
        .select({ trashedAt: cards.trashedAt, trashReason: cards.trashReason })
        .from(cards)
        .where(and(eq(cards.collectionId, collectionId), eq(cards.id, id)))
        .get();
      return card && { trashedAt: card.trashedAt, orphan: card.trashReason === "orphan" };
    }
    case "deck": {
      const deck = connection.db
        .select({ trashedAt: decks.trashedAt })
        .from(decks)
        .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
        .get();
      return deck && { trashedAt: deck.trashedAt, orphan: false };
    }
    default: {
      const exhaustive: never = entity;
      return exhaustive;
    }
  }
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
      return noteCommands["note.restore"].handle(ctx, {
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
    const { connection, collectionId, baseRevision, currentRevision } = ctx;
    const history =
      baseRevision === null
        ? null
        : readReplicaHistory(connection, collectionId, baseRevision, currentRevision);
    if (!history) {
      throw new CommandExecutionError(
        "STALE_BASE_REVISION",
        "The offline Collection checkpoint is no longer valid.",
      );
    }
    if (
      dependsOn.length > 0 &&
      connection.db
        .select({ id: commandReceipts.operationId })
        .from(commandReceipts)
        .where(
          and(
            eq(commandReceipts.collectionId, collectionId),
            inArray(commandReceipts.operationId, dependsOn),
          ),
        )
        .all().length !== dependsOn.length
    ) {
      throw new CommandExecutionError(
        "OFFLINE_DEPENDENCY_UNVERIFIED",
        "A required Pending Change has not been verified.",
      );
    }
    const { entity, trash } = changeTarget[change.kind];
    const label = entityLabel[entity];
    const target = loadTarget(ctx, entity, change.id);
    // A purge is final: never recreate the entity from the device's copy.
    if (!target) conflict(`This ${label} was permanently deleted on the Instance.`);
    const prerequisites = new Set(dependsOn);
    if (
      history.changes.some(
        (entry) =>
          touchedIds(entry, entity).includes(change.id) &&
          !(
            prerequisites.has(entry.operationId) &&
            offlineCommandTypes.has(entry.commandType as DomainCommand["type"])
          ),
      )
    ) {
      conflict(
        trash
          ? `This ${label} changed on the Instance before it could be moved to Trash.`
          : `This ${label} changed on the Instance before it could be restored.`,
      );
    }
    if (trash ? target.trashedAt !== null : target.trashedAt === null || target.orphan) {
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
