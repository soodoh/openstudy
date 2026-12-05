import { randomUUID } from "node:crypto";
import {
  executeCollectionCommand,
  listActiveCardIdsForNotes,
  listActiveNoteIdsForCards,
  type OpenStudyDatabase,
  previewBulkChangeNoteType,
  previewBulkFindReplace,
} from "@openstudy/db";
import { type BulkCardStateAction, DOMAIN_COMMAND_SCHEMA_VERSION } from "@openstudy/domain";
import { resolveMutationCollectionId, resolveUserCollectionId } from "./collection-access";
import { mapCommandFailure } from "./route-helpers";
import type {
  BrowserBulkActionData,
  BrowserBulkActionRequest,
  BrowserChangeNoteTypePreviewData,
  BrowserFindReplacePreviewData,
  CollectionMutationResult,
  CollectionQueryResult,
  PreviewBrowserChangeNoteTypeRequest,
  PreviewBrowserFindReplaceRequest,
} from "./runtime-registry";

const CARD_STATE_PAST_TENSE: Readonly<Record<BulkCardStateAction, string>> = {
  suspend: "Suspended",
  unsuspend: "Unsuspended",
  bury: "Buried",
  unbury: "Unburied",
};

function resolveActiveNoteIdsFromCardIds(
  database: OpenStudyDatabase,
  collectionId: string,
  cardIds: readonly string[],
): string[] {
  return listActiveNoteIdsForCards(database, collectionId, cardIds);
}

function resolveActiveCardIdsFromNoteIds(
  database: OpenStudyDatabase,
  collectionId: string,
  noteIds: readonly string[],
): string[] {
  return listActiveCardIdsForNotes(database, collectionId, noteIds);
}

export function previewUserBrowserChangeNoteType(
  database: OpenStudyDatabase,
  userId: string,
  input: PreviewBrowserChangeNoteTypeRequest,
): CollectionQueryResult<BrowserChangeNoteTypePreviewData> {
  const resolved = resolveUserCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }

  const preview = previewBulkChangeNoteType(database, resolved.collectionId, {
    noteIds: input.noteIds,
    targetNoteTypeId: input.targetNoteTypeId,
    fieldMapping: input.fieldMapping,
    templateMapping: input.templateMapping,
  });

  if (!preview) {
    return { ok: false, status: 404, error: "Could not compute Change Note Type preview." };
  }

  return { ok: true, data: preview };
}

export function previewUserBrowserFindReplace(
  database: OpenStudyDatabase,
  userId: string,
  input: PreviewBrowserFindReplaceRequest,
): CollectionQueryResult<BrowserFindReplacePreviewData> {
  const resolved = resolveUserCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }

  const preview = previewBulkFindReplace(database, resolved.collectionId, {
    noteIds: input.noteIds,
    find: input.find,
    replace: input.replace,
    fieldName: input.fieldName,
    useRegex: input.useRegex,
    caseSensitive: input.caseSensitive,
  });

  return { ok: true, data: preview };
}

export function executeUserBrowserBulkAction(
  database: OpenStudyDatabase,
  userId: string,
  input: BrowserBulkActionRequest,
): CollectionMutationResult<BrowserBulkActionData> {
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }

  const operationId = input.operationId?.trim() || randomUUID();
  const baseRevision = input.baseRevision ?? null;
  const now = input.now ?? Date.now();

  switch (input.action) {
    case "change_home_deck": {
      const targetCardIds =
        input.mode === "cards"
          ? [...new Set(input.ids)]
          : resolveActiveCardIdsFromNoteIds(database, resolved.collectionId, input.ids);

      if (targetCardIds.length === 0) {
        return {
          ok: false,
          status: 400,
          code: "INVALID_COMMAND",
          error: "No active Cards found for the selected items.",
        };
      }

      const cmdRes = executeCollectionCommand(
        database,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId,
          collectionId: resolved.collectionId,
          baseRevision,
          command: {
            type: "card.bulk_change_home_deck",
            payload: {
              cardIds: targetCardIds,
              targetDeckId: input.targetDeckId,
            },
          },
        },
        { actorUserId: userId, now },
      );

      if (!cmdRes.ok) {
        return mapCommandFailure(cmdRes);
      }

      const affectedNoteCount =
        input.mode === "notes"
          ? new Set(input.ids).size
          : resolveActiveNoteIdsFromCardIds(database, resolved.collectionId, targetCardIds).length;

      return {
        ok: true,
        status: 200,
        data: {
          action: input.action,
          affectedCardCount: targetCardIds.length,
          affectedNoteCount,
          summary: `Moved ${targetCardIds.length} ${targetCardIds.length === 1 ? "Card" : "Cards"} to the selected Home Deck.`,
        },
        receipt: cmdRes.receipt,
      };
    }

    case "set_card_state": {
      const uniqueCardIds = [...new Set(input.cardIds)];
      const cmdRes = executeCollectionCommand(
        database,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId,
          collectionId: resolved.collectionId,
          baseRevision,
          command: {
            type: "card.bulk_set_state",
            payload: {
              cardIds: uniqueCardIds,
              action: input.stateAction,
            },
          },
        },
        { actorUserId: userId, now },
      );

      if (!cmdRes.ok) {
        return mapCommandFailure(cmdRes);
      }

      const verb = CARD_STATE_PAST_TENSE[input.stateAction];
      return {
        ok: true,
        status: 200,
        data: {
          action: input.action,
          affectedCardCount: uniqueCardIds.length,
          affectedNoteCount: resolveActiveNoteIdsFromCardIds(
            database,
            resolved.collectionId,
            uniqueCardIds,
          ).length,
          summary: `${verb} ${uniqueCardIds.length} ${uniqueCardIds.length === 1 ? "Card" : "Cards"}.`,
        },
        receipt: cmdRes.receipt,
      };
    }

    case "set_due_date": {
      const uniqueCardIds = [...new Set(input.cardIds)];
      const cmdRes = executeCollectionCommand(
        database,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId,
          collectionId: resolved.collectionId,
          baseRevision,
          command: {
            type: "card.set_due_date",
            payload: {
              cardIds: uniqueCardIds,
              minOffsetDays: input.minOffsetDays,
              maxOffsetDays: input.maxOffsetDays,
              updateInterval: input.updateInterval,
            },
          },
        },
        { actorUserId: userId, now },
      );

      if (!cmdRes.ok) {
        return mapCommandFailure(cmdRes);
      }

      return {
        ok: true,
        status: 200,
        data: {
          action: input.action,
          affectedCardCount: uniqueCardIds.length,
          affectedNoteCount: resolveActiveNoteIdsFromCardIds(
            database,
            resolved.collectionId,
            uniqueCardIds,
          ).length,
          summary: `Updated due dates for ${uniqueCardIds.length} ${uniqueCardIds.length === 1 ? "Card" : "Cards"}.`,
        },
        receipt: cmdRes.receipt,
      };
    }

    case "reset_cards": {
      const uniqueCardIds = [...new Set(input.cardIds)];
      const cmdRes = executeCollectionCommand(
        database,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId,
          collectionId: resolved.collectionId,
          baseRevision,
          command: {
            type: "card.reset",
            payload: {
              cardIds: uniqueCardIds,
              restoreNewPosition: input.restoreNewPosition,
              resetCounts: input.resetCounts,
            },
          },
        },
        { actorUserId: userId, now },
      );

      if (!cmdRes.ok) {
        return mapCommandFailure(cmdRes);
      }

      return {
        ok: true,
        status: 200,
        data: {
          action: input.action,
          affectedCardCount: uniqueCardIds.length,
          affectedNoteCount: resolveActiveNoteIdsFromCardIds(
            database,
            resolved.collectionId,
            uniqueCardIds,
          ).length,
          summary: `Reset ${uniqueCardIds.length} ${uniqueCardIds.length === 1 ? "Card" : "Cards"} to New.`,
        },
        receipt: cmdRes.receipt,
      };
    }

    case "update_tags": {
      const targetNoteIds =
        input.mode === "notes"
          ? [...new Set(input.ids)]
          : resolveActiveNoteIdsFromCardIds(database, resolved.collectionId, input.ids);

      if (targetNoteIds.length === 0) {
        return {
          ok: false,
          status: 400,
          code: "INVALID_COMMAND",
          error: "No active Notes found for the selected items.",
        };
      }

      const cmdRes = executeCollectionCommand(
        database,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId,
          collectionId: resolved.collectionId,
          baseRevision,
          command: {
            type: "note.bulk_update_tags",
            payload: {
              noteIds: targetNoteIds,
              ...(input.addTags && input.addTags.length > 0 ? { addTags: input.addTags } : {}),
              ...(input.removeTags && input.removeTags.length > 0
                ? { removeTags: input.removeTags }
                : {}),
            },
          },
        },
        { actorUserId: userId, now },
      );

      if (!cmdRes.ok) {
        return mapCommandFailure(cmdRes);
      }

      const affectedCardCount =
        input.mode === "cards"
          ? new Set(input.ids).size
          : resolveActiveCardIdsFromNoteIds(database, resolved.collectionId, targetNoteIds).length;

      return {
        ok: true,
        status: 200,
        data: {
          action: input.action,
          affectedCardCount,
          affectedNoteCount: targetNoteIds.length,
          summary: `Updated Tags on ${targetNoteIds.length} ${targetNoteIds.length === 1 ? "Note" : "Notes"}.`,
        },
        receipt: cmdRes.receipt,
      };
    }

    case "trash_notes": {
      const targetNoteIds =
        input.mode === "notes"
          ? [...new Set(input.ids)]
          : resolveActiveNoteIdsFromCardIds(database, resolved.collectionId, input.ids);

      if (targetNoteIds.length === 0) {
        return {
          ok: false,
          status: 400,
          code: "INVALID_COMMAND",
          error: "No active Notes found for the selected items.",
        };
      }

      const affectedCardIdsBefore = resolveActiveCardIdsFromNoteIds(
        database,
        resolved.collectionId,
        targetNoteIds,
      );

      const cmdRes = executeCollectionCommand(
        database,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId,
          collectionId: resolved.collectionId,
          baseRevision,
          command: {
            type: "note.bulk_trash",
            payload: { noteIds: targetNoteIds },
          },
        },
        { actorUserId: userId, now },
      );

      if (!cmdRes.ok) {
        return mapCommandFailure(cmdRes);
      }

      return {
        ok: true,
        status: 200,
        data: {
          action: input.action,
          affectedCardCount: affectedCardIdsBefore.length,
          affectedNoteCount: targetNoteIds.length,
          summary: `Moved ${targetNoteIds.length} ${targetNoteIds.length === 1 ? "Note" : "Notes"} (${affectedCardIdsBefore.length} ${affectedCardIdsBefore.length === 1 ? "Card" : "Cards"}) to Trash.`,
        },
        receipt: cmdRes.receipt,
      };
    }

    case "change_note_type": {
      const uniqueNoteIds = [...new Set(input.noteIds)];
      const cmdRes = executeCollectionCommand(
        database,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId,
          collectionId: resolved.collectionId,
          baseRevision,
          command: {
            type: "note.bulk_change_note_type",
            payload: {
              noteIds: uniqueNoteIds,
              targetNoteTypeId: input.targetNoteTypeId,
              fieldMapping: input.fieldMapping,
              templateMapping: input.templateMapping,
              confirmOrphanCards: input.confirmOrphanCards,
            },
          },
        },
        { actorUserId: userId, now },
      );

      if (!cmdRes.ok) {
        return mapCommandFailure(cmdRes);
      }

      const activeCardCount = resolveActiveCardIdsFromNoteIds(
        database,
        resolved.collectionId,
        uniqueNoteIds,
      ).length;

      return {
        ok: true,
        status: 200,
        data: {
          action: input.action,
          affectedCardCount: activeCardCount,
          affectedNoteCount: uniqueNoteIds.length,
          summary: `Changed Note Type for ${uniqueNoteIds.length} ${uniqueNoteIds.length === 1 ? "Note" : "Notes"}.`,
        },
        receipt: cmdRes.receipt,
      };
    }

    case "find_replace": {
      const uniqueNoteIds = [...new Set(input.noteIds)];
      const cmdRes = executeCollectionCommand(
        database,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId,
          collectionId: resolved.collectionId,
          baseRevision,
          command: {
            type: "note.bulk_find_replace",
            payload: {
              noteIds: uniqueNoteIds,
              find: input.find,
              replace: input.replace,
              fieldName: input.fieldName,
              useRegex: input.useRegex,
              caseSensitive: input.caseSensitive,
              confirmOrphanCards: input.confirmOrphanCards,
            },
          },
        },
        { actorUserId: userId, now },
      );

      if (!cmdRes.ok) {
        return mapCommandFailure(cmdRes);
      }

      const updatedNoteCount = cmdRes.receipt.entityIds.filter((id) =>
        uniqueNoteIds.includes(id),
      ).length;

      return {
        ok: true,
        status: 200,
        data: {
          action: input.action,
          affectedCardCount: resolveActiveCardIdsFromNoteIds(
            database,
            resolved.collectionId,
            uniqueNoteIds,
          ).length,
          affectedNoteCount: updatedNoteCount,
          summary:
            updatedNoteCount > 0
              ? `Applied Find & Replace across ${updatedNoteCount} ${updatedNoteCount === 1 ? "Note" : "Notes"}.`
              : "No Notes were modified by Find & Replace.",
        },
        receipt: cmdRes.receipt,
      };
    }

    default: {
      const exhaustive: never = input;
      return exhaustive;
    }
  }
}
