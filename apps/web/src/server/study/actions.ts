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
  type DomainCommandResult,
  RATING_LABELS,
  type SchedulingState,
} from "@openstudy/domain";
import { buryCard, scheduleReview, suspendCard } from "@openstudy/scheduler";
import { resolveUserCollectionId } from "../collection-access";
import { mapCommandErrorToHttpStatus } from "../route-helpers";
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
import { buildScheduleContextForCard } from "./shared";

const ACTION_UNDO_LABELS: Readonly<Record<StudyCardActionKind, string>> = {
  bury_card: "Undo Bury Card",
  bury_note: "Undo Bury Note",
  suspend_card: "Undo Suspend Card",
  suspend_note: "Undo Suspend Note",
};

type StudyMutationError = Extract<CollectionMutationResult<never>, { ok: false }>;

function resolveMutationCollectionId(
  database: OpenStudyDatabase,
  userId: string,
): { readonly ok: true; readonly collectionId: string } | StudyMutationError {
  const resolved = resolveUserCollectionId(database, userId);
  if (!resolved.ok) {
    return {
      ok: false,
      status: resolved.status,
      code: resolved.status === 403 ? "FORBIDDEN" : "COLLECTION_NOT_FOUND",
      error: resolved.error,
    };
  }
  return resolved;
}

function mapCommandFailure(
  cmdRes: Extract<DomainCommandResult, { ok: false }>,
): StudyMutationError {
  return {
    ok: false,
    status: mapCommandErrorToHttpStatus(cmdRes.code),
    code: cmdRes.code,
    error: cmdRes.message,
    ...(cmdRes.currentRevision !== undefined ? { currentRevision: cmdRes.currentRevision } : {}),
  };
}

export async function rateStudyCard(
  database: OpenStudyDatabase,
  userId: string,
  input: RateStudyCardRequest,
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

  if (detail.card.scheduling.filteredDeckId !== null) {
    return {
      ok: false,
      status: 409,
      code: "INVARIANT_VIOLATION",
      error: "Cannot rate a Card currently in a Filtered Deck.",
      currentRevision: snapshot.collection.revision,
    };
  }

  const scheduleCtx = buildScheduleContextForCard(snapshot, detail.card, now);
  const scheduled = scheduleReview({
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

  const nextSessionRes = await getStudySession(database, userId, {
    deckId: input.deckId,
    studyEarly: input.studyEarly,
    now,
  });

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

  const nextSessionRes = await getStudySession(database, userId, {
    deckId: input.deckId,
    studyEarly: input.studyEarly,
    now,
  });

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

  const nextSessionRes = await getStudySession(database, userId, {
    deckId: input.deckId,
    studyEarly: input.studyEarly,
    preferredCardId: restoredCardId ?? undefined,
    now,
  });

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
