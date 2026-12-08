import { randomUUID } from "node:crypto";
import { getCollectionTrash } from "@openstudy/db";
import type { CollectionContext } from "./collection-context";
import { mapCommandFailure } from "./route-helpers";
import type {
  CollectionMutationResult,
  CollectionQueryResult,
  EmptyTrashRequest,
  PurgeTrashItemsRequest,
  RestoreCardRequest,
  RestoreDeckRequest,
  RestoreNoteRequest,
  RestoreTrashItemsRequest,
  TrashCardRequest,
  TrashDeckRequest,
  TrashNoteRequest,
  TrashOverviewData,
} from "./runtime-registry";

export function getUserCollectionTrash(
  ctx: CollectionContext,
  now?: number,
): CollectionQueryResult<TrashOverviewData> {
  const trash = getCollectionTrash(ctx.database, ctx.collectionId, { now });
  if (!trash) {
    return { ok: false, status: 404, error: "Collection not found." };
  }
  return { ok: true, data: trash };
}

export function trashCollectionDeck(
  ctx: CollectionContext,
  input: TrashDeckRequest,
): CollectionMutationResult<{ readonly deckId: string }> {
  const res = ctx.run(
    { type: "deck.trash", payload: { id: input.deckId } },
    { operationId: input.operationId, baseRevision: input.baseRevision },
  );
  if (!res.ok) {
    return mapCommandFailure(res);
  }
  return { ok: true, status: 200, data: { deckId: input.deckId }, receipt: res.receipt };
}

export function restoreCollectionDeck(
  ctx: CollectionContext,
  input: RestoreDeckRequest,
): CollectionMutationResult<{ readonly deckId: string }> {
  const res = ctx.run(
    { type: "deck.restore", payload: { id: input.deckId } },
    { operationId: input.operationId, baseRevision: input.baseRevision },
  );
  if (!res.ok) {
    return mapCommandFailure(res);
  }
  return { ok: true, status: 200, data: { deckId: input.deckId }, receipt: res.receipt };
}

export function trashCollectionNote(
  ctx: CollectionContext,
  input: TrashNoteRequest,
): CollectionMutationResult<{ readonly noteId: string }> {
  const res = ctx.run(
    { type: "note.trash", payload: { id: input.noteId } },
    { operationId: input.operationId, baseRevision: input.baseRevision },
  );
  if (!res.ok) {
    return mapCommandFailure(res);
  }
  return { ok: true, status: 200, data: { noteId: input.noteId }, receipt: res.receipt };
}

export function restoreCollectionNote(
  ctx: CollectionContext,
  input: RestoreNoteRequest,
): CollectionMutationResult<{ readonly noteId: string }> {
  const res = ctx.run(
    {
      type: "note.restore",
      payload: {
        id: input.noteId,
        ...(input.targetDeckId !== undefined ? { targetDeckId: input.targetDeckId } : {}),
      },
    },
    { operationId: input.operationId, baseRevision: input.baseRevision },
  );
  if (!res.ok) {
    return mapCommandFailure(res);
  }
  return { ok: true, status: 200, data: { noteId: input.noteId }, receipt: res.receipt };
}

export function trashCollectionCard(
  ctx: CollectionContext,
  input: TrashCardRequest,
): CollectionMutationResult<{ readonly cardId: string }> {
  const res = ctx.run(
    { type: "card.trash", payload: { id: input.cardId } },
    { operationId: input.operationId, baseRevision: input.baseRevision },
  );
  if (!res.ok) {
    return mapCommandFailure(res);
  }
  return { ok: true, status: 200, data: { cardId: input.cardId }, receipt: res.receipt };
}

export function restoreCollectionCard(
  ctx: CollectionContext,
  input: RestoreCardRequest,
): CollectionMutationResult<{ readonly cardId: string }> {
  const res = ctx.run(
    {
      type: "card.restore",
      payload: {
        id: input.cardId,
        ...(input.targetDeckId !== undefined ? { targetDeckId: input.targetDeckId } : {}),
      },
    },
    { operationId: input.operationId, baseRevision: input.baseRevision },
  );
  if (!res.ok) {
    return mapCommandFailure(res);
  }
  return { ok: true, status: 200, data: { cardId: input.cardId }, receipt: res.receipt };
}

/**
 * Restores one or more trashed Decks, Notes, and/or Cards.
 * Restores Decks first so Notes/Cards in the same bulk selection whose Home Deck was also
 * selected automatically restore cleanly into their original Deck.
 */
export function restoreCollectionTrashItems(
  ctx: CollectionContext,
  input: RestoreTrashItemsRequest,
): CollectionMutationResult<{ readonly restoredIds: readonly string[] }> {
  const deckIds = [...new Set(input.deckIds ?? [])];
  const noteIds = [...new Set(input.noteIds ?? [])];
  const cardIds = [...new Set(input.cardIds ?? [])];

  if (deckIds.length + noteIds.length + cardIds.length === 0) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_COMMAND",
      error: "Select at least one Deck, Note, or Card to restore.",
    };
  }

  const baseOpId = input.operationId?.trim() || randomUUID();
  let nextBaseRevision = input.baseRevision ?? null;
  let lastReceipt:
    | Extract<
        CollectionMutationResult<{ readonly restoredIds: readonly string[] }>,
        { ok: true }
      >["receipt"]
    | null = null;
  const restoredIds: string[] = [];

  for (const [i, deckId] of deckIds.entries()) {
    const res = restoreCollectionDeck(ctx, {
      deckId,
      operationId: `${baseOpId}:deck:${i}:${deckId}`,
      baseRevision: nextBaseRevision,
    });
    if (!res.ok) {
      return res;
    }
    lastReceipt = res.receipt;
    restoredIds.push(...res.receipt.entityIds);
    if (nextBaseRevision !== null) {
      nextBaseRevision = res.receipt.resultingRevision;
    }
  }

  for (const [i, noteId] of noteIds.entries()) {
    const res = restoreCollectionNote(ctx, {
      noteId,
      targetDeckId: input.targetDeckId,
      operationId: `${baseOpId}:note:${i}:${noteId}`,
      baseRevision: nextBaseRevision,
    });
    if (!res.ok) {
      return res;
    }
    lastReceipt = res.receipt;
    restoredIds.push(...res.receipt.entityIds);
    if (nextBaseRevision !== null) {
      nextBaseRevision = res.receipt.resultingRevision;
    }
  }

  for (const [i, cardId] of cardIds.entries()) {
    const res = restoreCollectionCard(ctx, {
      cardId,
      targetDeckId: input.targetDeckId,
      operationId: `${baseOpId}:card:${i}:${cardId}`,
      baseRevision: nextBaseRevision,
    });
    if (!res.ok) {
      return res;
    }
    lastReceipt = res.receipt;
    restoredIds.push(...res.receipt.entityIds);
    if (nextBaseRevision !== null) {
      nextBaseRevision = res.receipt.resultingRevision;
    }
  }

  if (!lastReceipt) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_COMMAND",
      error: "Nothing restored.",
    };
  }

  return {
    ok: true,
    status: 200,
    data: { restoredIds: [...new Set(restoredIds)] },
    receipt: lastReceipt,
  };
}

export function purgeCollectionTrashItems(
  ctx: CollectionContext,
  input: PurgeTrashItemsRequest,
): CollectionMutationResult<{ readonly purgedIds: readonly string[] }> {
  const res = ctx.run(
    {
      type: "trash.purge_items",
      payload: {
        ...(input.deckIds !== undefined ? { deckIds: input.deckIds } : {}),
        ...(input.noteIds !== undefined ? { noteIds: input.noteIds } : {}),
        ...(input.cardIds !== undefined ? { cardIds: input.cardIds } : {}),
      },
    },
    { operationId: input.operationId, baseRevision: input.baseRevision },
  );
  if (!res.ok) {
    return mapCommandFailure(res);
  }
  return {
    ok: true,
    status: 200,
    data: { purgedIds: res.receipt.entityIds },
    receipt: res.receipt,
  };
}

export function emptyCollectionTrash(
  ctx: CollectionContext,
  input?: EmptyTrashRequest,
): CollectionMutationResult<{ readonly purgedIds: readonly string[] }> {
  const res = ctx.run(
    { type: "trash.empty", payload: {} },
    { operationId: input?.operationId, baseRevision: input?.baseRevision },
  );
  if (!res.ok) {
    return mapCommandFailure(res);
  }
  return {
    ok: true,
    status: 200,
    data: { purgedIds: res.receipt.entityIds },
    receipt: res.receipt,
  };
}
