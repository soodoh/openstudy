import { randomUUID } from "node:crypto";
import {
  executeCollectionCommand,
  getCollectionTrash,
  type OpenStudyDatabase,
} from "@openstudy/db";
import { DOMAIN_COMMAND_SCHEMA_VERSION } from "@openstudy/domain";
import { resolveMutationCollectionId, resolveUserCollectionId } from "./collection-access";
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
  database: OpenStudyDatabase,
  userId: string,
  now?: number,
): CollectionQueryResult<TrashOverviewData> {
  const resolved = resolveUserCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }
  const trash = getCollectionTrash(database, resolved.collectionId, { now });
  if (!trash) {
    return { ok: false, status: 404, error: "Collection not found." };
  }
  return { ok: true, data: trash };
}

export function trashCollectionDeck(
  database: OpenStudyDatabase,
  userId: string,
  input: TrashDeckRequest,
): CollectionMutationResult<{ readonly deckId: string }> {
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }
  const res = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: input.operationId?.trim() || randomUUID(),
      collectionId: resolved.collectionId,
      baseRevision: input.baseRevision ?? null,
      command: { type: "deck.trash", payload: { id: input.deckId } },
    },
    { actorUserId: userId },
  );
  if (!res.ok) {
    return mapCommandFailure(res);
  }
  return { ok: true, status: 200, data: { deckId: input.deckId }, receipt: res.receipt };
}

export function restoreCollectionDeck(
  database: OpenStudyDatabase,
  userId: string,
  input: RestoreDeckRequest,
): CollectionMutationResult<{ readonly deckId: string }> {
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }
  const res = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: input.operationId?.trim() || randomUUID(),
      collectionId: resolved.collectionId,
      baseRevision: input.baseRevision ?? null,
      command: { type: "deck.restore", payload: { id: input.deckId } },
    },
    { actorUserId: userId },
  );
  if (!res.ok) {
    return mapCommandFailure(res);
  }
  return { ok: true, status: 200, data: { deckId: input.deckId }, receipt: res.receipt };
}

export function trashCollectionNote(
  database: OpenStudyDatabase,
  userId: string,
  input: TrashNoteRequest,
): CollectionMutationResult<{ readonly noteId: string }> {
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }
  const res = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: input.operationId?.trim() || randomUUID(),
      collectionId: resolved.collectionId,
      baseRevision: input.baseRevision ?? null,
      command: { type: "note.trash", payload: { id: input.noteId } },
    },
    { actorUserId: userId },
  );
  if (!res.ok) {
    return mapCommandFailure(res);
  }
  return { ok: true, status: 200, data: { noteId: input.noteId }, receipt: res.receipt };
}

export function restoreCollectionNote(
  database: OpenStudyDatabase,
  userId: string,
  input: RestoreNoteRequest,
): CollectionMutationResult<{ readonly noteId: string }> {
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }
  const res = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: input.operationId?.trim() || randomUUID(),
      collectionId: resolved.collectionId,
      baseRevision: input.baseRevision ?? null,
      command: {
        type: "note.restore",
        payload: {
          id: input.noteId,
          ...(input.targetDeckId !== undefined ? { targetDeckId: input.targetDeckId } : {}),
        },
      },
    },
    { actorUserId: userId },
  );
  if (!res.ok) {
    return mapCommandFailure(res);
  }
  return { ok: true, status: 200, data: { noteId: input.noteId }, receipt: res.receipt };
}

export function trashCollectionCard(
  database: OpenStudyDatabase,
  userId: string,
  input: TrashCardRequest,
): CollectionMutationResult<{ readonly cardId: string }> {
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }
  const res = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: input.operationId?.trim() || randomUUID(),
      collectionId: resolved.collectionId,
      baseRevision: input.baseRevision ?? null,
      command: { type: "card.trash", payload: { id: input.cardId } },
    },
    { actorUserId: userId },
  );
  if (!res.ok) {
    return mapCommandFailure(res);
  }
  return { ok: true, status: 200, data: { cardId: input.cardId }, receipt: res.receipt };
}

export function restoreCollectionCard(
  database: OpenStudyDatabase,
  userId: string,
  input: RestoreCardRequest,
): CollectionMutationResult<{ readonly cardId: string }> {
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }
  const res = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: input.operationId?.trim() || randomUUID(),
      collectionId: resolved.collectionId,
      baseRevision: input.baseRevision ?? null,
      command: {
        type: "card.restore",
        payload: {
          id: input.cardId,
          ...(input.targetDeckId !== undefined ? { targetDeckId: input.targetDeckId } : {}),
        },
      },
    },
    { actorUserId: userId },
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
  database: OpenStudyDatabase,
  userId: string,
  input: RestoreTrashItemsRequest,
): CollectionMutationResult<{ readonly restoredIds: readonly string[] }> {
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }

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
    const res = restoreCollectionDeck(database, userId, {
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
    const res = restoreCollectionNote(database, userId, {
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
    const res = restoreCollectionCard(database, userId, {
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
  database: OpenStudyDatabase,
  userId: string,
  input: PurgeTrashItemsRequest,
): CollectionMutationResult<{ readonly purgedIds: readonly string[] }> {
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }
  const res = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: input.operationId?.trim() || randomUUID(),
      collectionId: resolved.collectionId,
      baseRevision: input.baseRevision ?? null,
      command: {
        type: "trash.purge_items",
        payload: {
          ...(input.deckIds !== undefined ? { deckIds: input.deckIds } : {}),
          ...(input.noteIds !== undefined ? { noteIds: input.noteIds } : {}),
          ...(input.cardIds !== undefined ? { cardIds: input.cardIds } : {}),
        },
      },
    },
    { actorUserId: userId },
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
  database: OpenStudyDatabase,
  userId: string,
  input?: EmptyTrashRequest,
): CollectionMutationResult<{ readonly purgedIds: readonly string[] }> {
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }
  const res = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: input?.operationId?.trim() || randomUUID(),
      collectionId: resolved.collectionId,
      baseRevision: input?.baseRevision ?? null,
      command: { type: "trash.empty", payload: {} },
    },
    { actorUserId: userId },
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
