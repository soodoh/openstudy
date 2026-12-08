import {
  listActiveCardIdsForNotes,
  listActiveNoteIdsForCards,
  type OpenStudyDatabase,
  previewBulkChangeNoteType,
  previewBulkFindReplace,
} from "@openstudy/db";
import type { BulkCardStateAction } from "@openstudy/domain";
import type { CollectionContext } from "./collection-context";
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
  ctx: CollectionContext,
  input: PreviewBrowserChangeNoteTypeRequest,
): CollectionQueryResult<BrowserChangeNoteTypePreviewData> {
  const preview = previewBulkChangeNoteType(ctx.database, ctx.collectionId, {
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
  ctx: CollectionContext,
  input: PreviewBrowserFindReplaceRequest,
): CollectionQueryResult<BrowserFindReplacePreviewData> {
  const preview = previewBulkFindReplace(ctx.database, ctx.collectionId, {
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
  ctx: CollectionContext,
  input: BrowserBulkActionRequest,
): CollectionMutationResult<BrowserBulkActionData> {
  const run = {
    operationId: input.operationId,
    baseRevision: input.baseRevision,
    now: input.now,
  } as const;

  switch (input.action) {
    case "change_home_deck": {
      const targetCardIds =
        input.mode === "cards"
          ? [...new Set(input.ids)]
          : resolveActiveCardIdsFromNoteIds(ctx.database, ctx.collectionId, input.ids);

      if (targetCardIds.length === 0) {
        return {
          ok: false,
          status: 400,
          code: "INVALID_COMMAND",
          error: "No active Cards found for the selected items.",
        };
      }

      const cmdRes = ctx.run(
        {
          type: "card.bulk_change_home_deck",
          payload: {
            cardIds: targetCardIds,
            targetDeckId: input.targetDeckId,
          },
        },
        run,
      );

      if (!cmdRes.ok) {
        return mapCommandFailure(cmdRes);
      }

      const affectedNoteCount =
        input.mode === "notes"
          ? new Set(input.ids).size
          : resolveActiveNoteIdsFromCardIds(ctx.database, ctx.collectionId, targetCardIds).length;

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
      const cmdRes = ctx.run(
        {
          type: "card.bulk_set_state",
          payload: {
            cardIds: uniqueCardIds,
            action: input.stateAction,
          },
        },
        run,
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
            ctx.database,
            ctx.collectionId,
            uniqueCardIds,
          ).length,
          summary: `${verb} ${uniqueCardIds.length} ${uniqueCardIds.length === 1 ? "Card" : "Cards"}.`,
        },
        receipt: cmdRes.receipt,
      };
    }

    case "set_due_date": {
      const uniqueCardIds = [...new Set(input.cardIds)];
      const cmdRes = ctx.run(
        {
          type: "card.set_due_date",
          payload: {
            cardIds: uniqueCardIds,
            minOffsetDays: input.minOffsetDays,
            maxOffsetDays: input.maxOffsetDays,
            updateInterval: input.updateInterval,
          },
        },
        run,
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
            ctx.database,
            ctx.collectionId,
            uniqueCardIds,
          ).length,
          summary: `Updated due dates for ${uniqueCardIds.length} ${uniqueCardIds.length === 1 ? "Card" : "Cards"}.`,
        },
        receipt: cmdRes.receipt,
      };
    }

    case "reset_cards": {
      const uniqueCardIds = [...new Set(input.cardIds)];
      const cmdRes = ctx.run(
        {
          type: "card.reset",
          payload: {
            cardIds: uniqueCardIds,
            restoreNewPosition: input.restoreNewPosition,
            resetCounts: input.resetCounts,
          },
        },
        run,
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
            ctx.database,
            ctx.collectionId,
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
          : resolveActiveNoteIdsFromCardIds(ctx.database, ctx.collectionId, input.ids);

      if (targetNoteIds.length === 0) {
        return {
          ok: false,
          status: 400,
          code: "INVALID_COMMAND",
          error: "No active Notes found for the selected items.",
        };
      }

      const cmdRes = ctx.run(
        {
          type: "note.bulk_update_tags",
          payload: {
            noteIds: targetNoteIds,
            ...(input.addTags && input.addTags.length > 0 ? { addTags: input.addTags } : {}),
            ...(input.removeTags && input.removeTags.length > 0
              ? { removeTags: input.removeTags }
              : {}),
          },
        },
        run,
      );

      if (!cmdRes.ok) {
        return mapCommandFailure(cmdRes);
      }

      const affectedCardCount =
        input.mode === "cards"
          ? new Set(input.ids).size
          : resolveActiveCardIdsFromNoteIds(ctx.database, ctx.collectionId, targetNoteIds).length;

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
          : resolveActiveNoteIdsFromCardIds(ctx.database, ctx.collectionId, input.ids);

      if (targetNoteIds.length === 0) {
        return {
          ok: false,
          status: 400,
          code: "INVALID_COMMAND",
          error: "No active Notes found for the selected items.",
        };
      }

      const affectedCardIdsBefore = resolveActiveCardIdsFromNoteIds(
        ctx.database,
        ctx.collectionId,
        targetNoteIds,
      );

      const cmdRes = ctx.run(
        {
          type: "note.bulk_trash",
          payload: { noteIds: targetNoteIds },
        },
        run,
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
      const cmdRes = ctx.run(
        {
          type: "note.bulk_change_note_type",
          payload: {
            noteIds: uniqueNoteIds,
            targetNoteTypeId: input.targetNoteTypeId,
            fieldMapping: input.fieldMapping,
            templateMapping: input.templateMapping,
            confirmOrphanCards: input.confirmOrphanCards,
          },
        },
        run,
      );

      if (!cmdRes.ok) {
        return mapCommandFailure(cmdRes);
      }

      const activeCardCount = resolveActiveCardIdsFromNoteIds(
        ctx.database,
        ctx.collectionId,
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
      const cmdRes = ctx.run(
        {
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
        run,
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
            ctx.database,
            ctx.collectionId,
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
