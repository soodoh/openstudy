import { randomUUID } from "node:crypto";
import {
  executeCollectionCommand,
  getCollectionByUserId,
  loadCardStudyDetail,
  loadCollectionStudySnapshot,
  loadReviewById,
  type OpenStudyDatabase,
} from "@openstudy/db";
import {
  type Card,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  RATING_LABELS,
  type SchedulingState,
} from "@openstudy/domain";
import {
  buryCard,
  scheduleFilteredDeckReview,
  scheduleReview,
  suspendCard,
} from "@openstudy/scheduler";
import { resolveMutationCollectionId } from "../collection-access";
import { mapCommandFailure } from "../route-helpers";
import type {
  CollectionMutationResult,
  RateStudyCardData,
  RateStudyCardRequest,
  StudyCardActionData,
  StudyCardActionKind,
  StudyCardActionRequest,
  StudyUndoEntry,
  UndoStudyActionData,
  UndoStudyActionRequest,
} from "../runtime-registry";
import { getStudySession } from "./session";
import { buildScheduleContextForCard, type StudyMediaSigningContext } from "./shared";

const ACTION_UNDO_LABELS: Readonly<Record<StudyCardActionKind, string>> = {
  bury_card: "Undo Bury Card",
  bury_note: "Undo Bury Note",
  suspend_card: "Undo Suspend Card",
  suspend_note: "Undo Suspend Note",
  set_due_date: "Undo Set Due Date",
  reset_card: "Undo Reset Card",
  trash_note: "Undo Delete to Trash",
};

export async function rateStudyCard(
  database: OpenStudyDatabase,
  userId: string,
  input: RateStudyCardRequest,
  mediaSigning?: StudyMediaSigningContext,
): Promise<CollectionMutationResult<RateStudyCardData>> {
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }

  const now = input.now ?? Date.now();
  const snapshot = loadCollectionStudySnapshot(database, resolved.collectionId, now);
  if (!snapshot) {
    return {
      ok: false,
      status: 404,
      code: "COLLECTION_NOT_FOUND",
      error: "Collection not found.",
    };
  }

  const detail = loadCardStudyDetail(database, resolved.collectionId, input.cardId);
  if (!detail) {
    return {
      ok: false,
      status: 404,
      code: "ENTITY_NOT_FOUND",
      error: `Card "${input.cardId}" not found.`,
    };
  }

  if (detail.card.trashedAt !== null) {
    return {
      ok: false,
      status: 409,
      code: "INVARIANT_VIOLATION",
      error: "Cannot rate a trashed Card.",
      currentRevision: snapshot.collection.revision,
    };
  }

  if (detail.card.scheduling.suspended) {
    return {
      ok: false,
      status: 409,
      code: "INVARIANT_VIOLATION",
      error: "Cannot rate a suspended Card.",
      currentRevision: snapshot.collection.revision,
    };
  }

  if (
    detail.card.scheduling.buriedUntilDay !== null &&
    snapshot.studyDay <= detail.card.scheduling.buriedUntilDay
  ) {
    return {
      ok: false,
      status: 409,
      code: "INVARIANT_VIOLATION",
      error: "Cannot rate a buried Card.",
      currentRevision: snapshot.collection.revision,
    };
  }

  const activeFilteredDeck = input.filteredDeckId
    ? (snapshot.filteredDecks.find((fd) => fd.id === input.filteredDeckId) ?? null)
    : null;

  if (input.filteredDeckId) {
    if (!activeFilteredDeck) {
      return {
        ok: false,
        status: 404,
        code: "ENTITY_NOT_FOUND",
        error: `Filtered Deck "${input.filteredDeckId}" not found.`,
        currentRevision: snapshot.collection.revision,
      };
    }
    if (detail.card.scheduling.filteredDeckId !== activeFilteredDeck.id) {
      return {
        ok: false,
        status: 409,
        code: "INVARIANT_VIOLATION",
        error: "Card is not currently in this Filtered Deck.",
        currentRevision: snapshot.collection.revision,
      };
    }
  } else if (detail.card.scheduling.filteredDeckId !== null) {
    return {
      ok: false,
      status: 409,
      code: "INVARIANT_VIOLATION",
      error: "Cannot rate a Card currently in a Filtered Deck.",
      currentRevision: snapshot.collection.revision,
    };
  }

  const scheduleCtx = buildScheduleContextForCard(snapshot, detail.card, now);
  const scheduled = activeFilteredDeck
    ? scheduleFilteredDeckReview({
        filteredDeck: activeFilteredDeck,
        card: detail.card,
        rating: input.rating,
        durationMs: input.durationMs,
        context: scheduleCtx,
        siblings: detail.siblings,
        noteTags: detail.note.tags,
      })
    : scheduleReview({
        card: detail.card,
        rating: input.rating,
        durationMs: input.durationMs,
        context: scheduleCtx,
        siblings: detail.siblings,
        noteTags: detail.note.tags,
      });

  const reviewId = randomUUID();
  const operationId = input.operationId?.trim() || randomUUID();
  const baseRevision =
    input.baseRevision !== undefined ? input.baseRevision : snapshot.collection.revision;

  const cmdRes = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId,
      collectionId: resolved.collectionId,
      baseRevision,
      command: {
        type: "review.record",
        payload: {
          id: reviewId,
          cardId: detail.card.id,
          attemptId: input.attemptId ?? null,
          reviewedAt: scheduled.reviewedAt,
          studyDay: scheduled.studyDay,
          kind: scheduled.kind,
          rating: scheduled.rating,
          durationMs: scheduled.durationMs,
          cardStateBefore: scheduled.cardStateBefore,
          scheduledDaysBefore: scheduled.scheduledDaysBefore,
          elapsedDays: scheduled.elapsedDays,
          stateBefore: scheduled.stateBefore,
          nextScheduling: scheduled.nextScheduling,
          ...(scheduled.buriedSiblingIds.length > 0 && scheduled.buriedUntilDay
            ? {
                burySiblings: {
                  cardIds: scheduled.buriedSiblingIds,
                  untilDay: scheduled.buriedUntilDay,
                },
              }
            : {}),
          addLeechTagToNote: scheduled.addedLeechTag,
        },
      },
    },
    { actorUserId: userId, now },
  );

  if (!cmdRes.ok) {
    return mapCommandFailure(cmdRes);
  }

  const persistedReviewId = cmdRes.receipt.entityIds[0] ?? reviewId;
  const undoEntry: StudyUndoEntry = {
    id: randomUUID(),
    label: `Undo rating (${RATING_LABELS[input.rating]})`,
    cardId: detail.card.id,
    action: {
      kind: "review",
      reviewId: persistedReviewId,
    },
  };

  const nextSessionRes = await getStudySession(
    database,
    userId,
    {
      deckId: input.filteredDeckId ? undefined : input.deckId,
      filteredDeckId: input.filteredDeckId,
      studyEarly: input.studyEarly,
      now,
    },
    mediaSigning,
  );

  if (!nextSessionRes.ok) {
    return {
      ok: false,
      status: nextSessionRes.status,
      code: "ENTITY_NOT_FOUND",
      error: nextSessionRes.error,
    };
  }

  return {
    ok: true,
    status: cmdRes.receipt.replayed ? 200 : 201,
    data: {
      reviewId: persistedReviewId,
      cardId: detail.card.id,
      rating: input.rating,
      studyDay: scheduled.studyDay,
      durationMs: scheduled.durationMs,
      nextScheduling: scheduled.nextScheduling,
      buriedSiblingIds: scheduled.buriedSiblingIds,
      leechTriggered: scheduled.leechTriggered,
      leechActionApplied: scheduled.leechActionApplied,
      addedLeechTag: scheduled.addedLeechTag,
      undoEntry,
      nextSession: nextSessionRes.data,
    },
    receipt: cmdRes.receipt,
  };
}

export async function applyStudyCardAction(
  database: OpenStudyDatabase,
  userId: string,
  input: StudyCardActionRequest,
  mediaSigning?: StudyMediaSigningContext,
): Promise<CollectionMutationResult<StudyCardActionData>> {
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }

  const now = input.now ?? Date.now();
  const snapshot = loadCollectionStudySnapshot(database, resolved.collectionId, now);
  if (!snapshot) {
    return {
      ok: false,
      status: 404,
      code: "COLLECTION_NOT_FOUND",
      error: "Collection not found.",
    };
  }

  const detail = loadCardStudyDetail(database, resolved.collectionId, input.cardId);
  if (!detail || detail.card.trashedAt !== null) {
    return {
      ok: false,
      status: 404,
      code: "ENTITY_NOT_FOUND",
      error: `Active Card "${input.cardId}" not found.`,
    };
  }

  const operationId = input.operationId?.trim() || randomUUID();
  const baseRevision =
    input.baseRevision !== undefined ? input.baseRevision : snapshot.collection.revision;

  if (input.action === "set_due_date") {
    const spec = input.setDueDate;
    if (
      !spec ||
      !Number.isInteger(spec.minOffsetDays) ||
      !Number.isInteger(spec.maxOffsetDays) ||
      spec.minOffsetDays < 0 ||
      spec.maxOffsetDays < spec.minOffsetDays
    ) {
      return {
        ok: false,
        status: 400,
        code: "INVALID_COMMAND",
        error: "Valid setDueDate offsets (minOffsetDays <= maxOffsetDays) are required.",
      };
    }

    const reviewId = randomUUID();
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
            cardIds: [detail.card.id],
            minOffsetDays: spec.minOffsetDays,
            maxOffsetDays: spec.maxOffsetDays,
            updateInterval: Boolean(spec.updateInterval),
            reviewIds: [reviewId],
          },
        },
      },
      { actorUserId: userId, now },
    );

    if (!cmdRes.ok) {
      return mapCommandFailure(cmdRes);
    }

    const persistedReviewId = cmdRes.receipt.entityIds[0] ?? reviewId;
    const undoEntry: StudyUndoEntry = {
      id: randomUUID(),
      label: ACTION_UNDO_LABELS.set_due_date,
      cardId: detail.card.id,
      action: {
        kind: "review",
        reviewId: persistedReviewId,
      },
    };

    const nextSessionRes = await getStudySession(
      database,
      userId,
      {
        deckId: input.filteredDeckId ? undefined : input.deckId,
        filteredDeckId: input.filteredDeckId,
        studyEarly: input.studyEarly,
        now,
      },
      mediaSigning,
    );

    if (!nextSessionRes.ok) {
      return {
        ok: false,
        status: nextSessionRes.status,
        code: "ENTITY_NOT_FOUND",
        error: nextSessionRes.error,
      };
    }

    return {
      ok: true,
      status: 200,
      data: {
        action: input.action,
        affectedCardIds: [detail.card.id],
        undoEntry,
        nextSession: nextSessionRes.data,
      },
      receipt: cmdRes.receipt,
    };
  }

  if (input.action === "reset_card") {
    const restoreNewPosition = input.resetCard?.restoreNewPosition ?? true;
    const resetCounts = input.resetCard?.resetCounts ?? false;
    const reviewId = randomUUID();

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
            cardIds: [detail.card.id],
            restoreNewPosition,
            resetCounts,
            reviewIds: [reviewId],
          },
        },
      },
      { actorUserId: userId, now },
    );

    if (!cmdRes.ok) {
      return mapCommandFailure(cmdRes);
    }

    const persistedReviewId = cmdRes.receipt.entityIds[0] ?? reviewId;
    const undoEntry: StudyUndoEntry = {
      id: randomUUID(),
      label: ACTION_UNDO_LABELS.reset_card,
      cardId: detail.card.id,
      action: {
        kind: "review",
        reviewId: persistedReviewId,
      },
    };

    const nextSessionRes = await getStudySession(
      database,
      userId,
      {
        deckId: input.filteredDeckId ? undefined : input.deckId,
        filteredDeckId: input.filteredDeckId,
        studyEarly: input.studyEarly,
        now,
      },
      mediaSigning,
    );

    if (!nextSessionRes.ok) {
      return {
        ok: false,
        status: nextSessionRes.status,
        code: "ENTITY_NOT_FOUND",
        error: nextSessionRes.error,
      };
    }

    return {
      ok: true,
      status: 200,
      data: {
        action: input.action,
        affectedCardIds: [detail.card.id],
        undoEntry,
        nextSession: nextSessionRes.data,
      },
      receipt: cmdRes.receipt,
    };
  }

  if (input.action === "trash_note") {
    const activeNoteCardIds = detail.siblings.filter((c) => c.trashedAt === null).map((c) => c.id);

    const cmdRes = executeCollectionCommand(
      database,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId,
        collectionId: resolved.collectionId,
        baseRevision,
        command: {
          type: "note.trash",
          payload: { id: detail.note.id },
        },
      },
      { actorUserId: userId, now },
    );

    if (!cmdRes.ok) {
      return mapCommandFailure(cmdRes);
    }

    const undoEntry: StudyUndoEntry = {
      id: randomUUID(),
      label: ACTION_UNDO_LABELS.trash_note,
      cardId: detail.card.id,
      action: {
        kind: "note_restore",
        noteId: detail.note.id,
      },
    };

    const nextSessionRes = await getStudySession(
      database,
      userId,
      {
        deckId: input.filteredDeckId ? undefined : input.deckId,
        filteredDeckId: input.filteredDeckId,
        studyEarly: input.studyEarly,
        now,
      },
      mediaSigning,
    );

    if (!nextSessionRes.ok) {
      return {
        ok: false,
        status: nextSessionRes.status,
        code: "ENTITY_NOT_FOUND",
        error: nextSessionRes.error,
      };
    }

    return {
      ok: true,
      status: 200,
      data: {
        action: input.action,
        affectedCardIds: activeNoteCardIds,
        undoEntry,
        nextSession: nextSessionRes.data,
      },
      receipt: cmdRes.receipt,
    };
  }

  let targets: readonly Card[];
  if (input.action === "bury_card" || input.action === "suspend_card") {
    targets = [detail.card];
  } else if (input.action === "bury_note") {
    targets = detail.siblings.filter((c) => c.trashedAt === null && !c.scheduling.suspended);
    if (targets.length === 0) {
      targets = [detail.card];
    }
  } else {
    targets = detail.siblings.filter((c) => c.trashedAt === null);
  }

  const isBury = input.action === "bury_card" || input.action === "bury_note";
  const snapshots: { readonly cardId: string; readonly previousScheduling: SchedulingState }[] = [];
  const updates: { readonly id: string; readonly scheduling: SchedulingState }[] = [];

  for (const target of targets) {
    snapshots.push({
      cardId: target.id,
      previousScheduling: { ...target.scheduling },
    });
    updates.push({
      id: target.id,
      scheduling: isBury
        ? buryCard(target.scheduling, snapshot.studyDay, "manual")
        : suspendCard(target.scheduling),
    });
  }

  const cmdRes = executeCollectionCommand(
    database,
    {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId,
      collectionId: resolved.collectionId,
      baseRevision,
      command: {
        type: "card.batch_update_scheduling",
        payload: { updates },
      },
    },
    { actorUserId: userId, now },
  );

  if (!cmdRes.ok) {
    return mapCommandFailure(cmdRes);
  }

  const undoEntry: StudyUndoEntry = {
    id: randomUUID(),
    label: ACTION_UNDO_LABELS[input.action],
    cardId: detail.card.id,
    action: {
      kind: "scheduling_restore",
      actionKind: input.action,
      snapshots,
    },
  };

  const nextSessionRes = await getStudySession(
    database,
    userId,
    {
      deckId: input.filteredDeckId ? undefined : input.deckId,
      filteredDeckId: input.filteredDeckId,
      studyEarly: input.studyEarly,
      now,
    },
    mediaSigning,
  );

  if (!nextSessionRes.ok) {
    return {
      ok: false,
      status: nextSessionRes.status,
      code: "ENTITY_NOT_FOUND",
      error: nextSessionRes.error,
    };
  }

  return {
    ok: true,
    status: 200,
    data: {
      action: input.action,
      affectedCardIds: updates.map((u) => u.id),
      undoEntry,
      nextSession: nextSessionRes.data,
    },
    receipt: cmdRes.receipt,
  };
}

export async function undoStudyAction(
  database: OpenStudyDatabase,
  userId: string,
  input: UndoStudyActionRequest,
  mediaSigning?: StudyMediaSigningContext,
): Promise<CollectionMutationResult<UndoStudyActionData>> {
  const resolved = resolveMutationCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }

  const now = input.now ?? Date.now();
  const collection = getCollectionByUserId(database, userId);
  if (!collection) {
    return {
      ok: false,
      status: 404,
      code: "COLLECTION_NOT_FOUND",
      error: "Collection not found.",
    };
  }

  const operationId = input.operationId?.trim() || randomUUID();
  const baseRevision = input.baseRevision !== undefined ? input.baseRevision : collection.revision;
  let restoredCardId: string | null = input.entry.cardId || null;
  let cmdRes: ReturnType<typeof executeCollectionCommand>;

  if (input.entry.action.kind === "review") {
    const reviewRow = loadReviewById(database, resolved.collectionId, input.entry.action.reviewId);
    if (!reviewRow) {
      return {
        ok: false,
        status: 404,
        code: "ENTITY_NOT_FOUND",
        error: `Review "${input.entry.action.reviewId}" not found.`,
      };
    }
    restoredCardId = reviewRow.cardId ?? restoredCardId;
    cmdRes = executeCollectionCommand(
      database,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId,
        collectionId: resolved.collectionId,
        baseRevision,
        command: {
          type: "review.undo",
          payload: {
            reviewId: input.entry.action.reviewId,
            undoneAt: now,
          },
        },
      },
      { actorUserId: userId, now },
    );
  } else if (input.entry.action.kind === "note_restore") {
    cmdRes = executeCollectionCommand(
      database,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId,
        collectionId: resolved.collectionId,
        baseRevision,
        command: {
          type: "note.restore",
          payload: { id: input.entry.action.noteId },
        },
      },
      { actorUserId: userId, now },
    );
  } else {
    if (input.entry.action.snapshots.length === 0) {
      return {
        ok: false,
        status: 400,
        code: "INVALID_COMMAND",
        error: "Undo entry contains no Card snapshots to restore.",
      };
    }
    cmdRes = executeCollectionCommand(
      database,
      {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId,
        collectionId: resolved.collectionId,
        baseRevision,
        command: {
          type: "card.batch_update_scheduling",
          payload: {
            updates: input.entry.action.snapshots.map((snapshot) => ({
              id: snapshot.cardId,
              scheduling: snapshot.previousScheduling,
            })),
          },
        },
      },
      { actorUserId: userId, now },
    );
  }

  if (!cmdRes.ok) {
    return mapCommandFailure(cmdRes);
  }

  const nextSessionRes = await getStudySession(
    database,
    userId,
    {
      deckId: input.filteredDeckId ? undefined : input.deckId,
      filteredDeckId: input.filteredDeckId,
      studyEarly: input.studyEarly,
      preferredCardId: restoredCardId ?? undefined,
      now,
    },
    mediaSigning,
  );

  if (!nextSessionRes.ok) {
    return {
      ok: false,
      status: nextSessionRes.status,
      code: "ENTITY_NOT_FOUND",
      error: nextSessionRes.error,
    };
  }

  return {
    ok: true,
    status: 200,
    data: {
      undoneLabel: input.entry.label,
      restoredCardId,
      nextSession: nextSessionRes.data,
    },
    receipt: cmdRes.receipt,
  };
}
