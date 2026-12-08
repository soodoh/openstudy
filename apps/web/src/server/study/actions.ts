import { randomUUID } from "node:crypto";
import {
  getCollectionByUserId,
  loadCardStudyDetail,
  loadCollectionStudySnapshot,
  loadReviewById,
} from "@openstudy/db";
import {
  type Card,
  type DomainCommandResult,
  RATING_LABELS,
  type SchedulingState,
} from "@openstudy/domain";
import {
  buildScheduleContextForCard,
  buryCard,
  scheduledReviewRecord,
  scheduleFilteredDeckReview,
  scheduleReview,
  suspendCard,
} from "@openstudy/scheduler";
import type { CollectionContext } from "../collection-context";
import { mapCommandFailure } from "../route-helpers";
import type {
  CollectionMutationResult,
  RateStudyCardData,
  RateStudyCardRequest,
  StudyCardActionData,
  StudyCardActionKind,
  StudyCardActionRequest,
  StudySessionData,
  StudyUndoEntry,
  UndoStudyActionData,
  UndoStudyActionRequest,
} from "../runtime-registry";
import { getStudySession } from "./session";
import type { StudyMediaSigningContext } from "./shared";

const ACTION_UNDO_LABELS: Readonly<Record<StudyCardActionKind, string>> = {
  bury_card: "Undo Bury Card",
  bury_note: "Undo Bury Note",
  suspend_card: "Undo Suspend Card",
  suspend_note: "Undo Suspend Note",
  set_due_date: "Undo Set Due Date",
  reset_card: "Undo Reset Card",
  trash_note: "Undo Delete to Trash",
};

async function loadNextSessionOrError(
  ctx: CollectionContext,
  options: {
    readonly deckId?: string;
    readonly filteredDeckId?: string;
    readonly studyEarly?: boolean;
    readonly preferredCardId?: string;
    readonly now: number;
  },
  mediaSigning?: StudyMediaSigningContext,
): Promise<
  | { readonly ok: true; readonly session: StudySessionData }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: "ENTITY_NOT_FOUND";
      readonly error: string;
    }
> {
  const nextSessionRes = await getStudySession(
    ctx,
    {
      deckId: options.filteredDeckId ? undefined : options.deckId,
      filteredDeckId: options.filteredDeckId,
      studyEarly: options.studyEarly,
      preferredCardId: options.preferredCardId,
      now: options.now,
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
  return { ok: true, session: nextSessionRes.data };
}

export async function rateStudyCard(
  ctx: CollectionContext,
  input: RateStudyCardRequest,
  mediaSigning?: StudyMediaSigningContext,
): Promise<CollectionMutationResult<RateStudyCardData>> {
  const now = input.now ?? Date.now();
  const snapshot = loadCollectionStudySnapshot(ctx.database, ctx.collectionId, now);
  if (!snapshot) {
    return {
      ok: false,
      status: 404,
      code: "COLLECTION_NOT_FOUND",
      error: "Collection not found.",
    };
  }

  const detail = loadCardStudyDetail(ctx.database, ctx.collectionId, input.cardId);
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
  const baseRevision =
    input.baseRevision !== undefined ? input.baseRevision : snapshot.collection.revision;

  const cmdRes = ctx.run(
    {
      type: "review.record",
      payload: scheduledReviewRecord(scheduled, {
        id: reviewId,
        cardId: detail.card.id,
        attemptId: input.attemptId ?? null,
        expectedFilteredDeckId: input.filteredDeckId ?? null,
      }),
    },
    { operationId: input.operationId, baseRevision: baseRevision, now: now },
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

  const nextSessionRes = await loadNextSessionOrError(
    ctx,
    {
      deckId: input.deckId,
      filteredDeckId: input.filteredDeckId,
      studyEarly: input.studyEarly,
      now,
    },
    mediaSigning,
  );
  if (!nextSessionRes.ok) {
    return nextSessionRes;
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
      nextSession: nextSessionRes.session,
    },
    receipt: cmdRes.receipt,
  };
}

export async function applyStudyCardAction(
  ctx: CollectionContext,
  input: StudyCardActionRequest,
  mediaSigning?: StudyMediaSigningContext,
): Promise<CollectionMutationResult<StudyCardActionData>> {
  const now = input.now ?? Date.now();
  const snapshot = loadCollectionStudySnapshot(ctx.database, ctx.collectionId, now);
  if (!snapshot) {
    return {
      ok: false,
      status: 404,
      code: "COLLECTION_NOT_FOUND",
      error: "Collection not found.",
    };
  }

  const detail = loadCardStudyDetail(ctx.database, ctx.collectionId, input.cardId);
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

  let cmdRes: DomainCommandResult;
  let affectedCardIds: readonly string[];
  let undoEntry: StudyUndoEntry;

  const action: StudyCardActionKind = input.action;
  switch (action) {
    case "set_due_date": {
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
      cmdRes = ctx.run(
        {
          type: "card.set_due_date",
          payload: {
            cardIds: [detail.card.id],
            minOffsetDays: spec.minOffsetDays,
            maxOffsetDays: spec.maxOffsetDays,
            updateInterval: Boolean(spec.updateInterval),
            reviewIds: [reviewId],
          },
        },
        { operationId: operationId, baseRevision: baseRevision, now: now },
      );
      if (!cmdRes.ok) {
        return mapCommandFailure(cmdRes);
      }

      const persistedReviewId = cmdRes.receipt.entityIds[0] ?? reviewId;
      affectedCardIds = [detail.card.id];
      undoEntry = {
        id: randomUUID(),
        label: ACTION_UNDO_LABELS.set_due_date,
        cardId: detail.card.id,
        action: {
          kind: "review",
          reviewId: persistedReviewId,
        },
      };
      break;
    }

    case "reset_card": {
      const restoreNewPosition = input.resetCard?.restoreNewPosition ?? true;
      const resetCounts = input.resetCard?.resetCounts ?? false;
      const reviewId = randomUUID();

      cmdRes = ctx.run(
        {
          type: "card.reset",
          payload: {
            cardIds: [detail.card.id],
            restoreNewPosition,
            resetCounts,
            reviewIds: [reviewId],
          },
        },
        { operationId: operationId, baseRevision: baseRevision, now: now },
      );
      if (!cmdRes.ok) {
        return mapCommandFailure(cmdRes);
      }

      const persistedReviewId = cmdRes.receipt.entityIds[0] ?? reviewId;
      affectedCardIds = [detail.card.id];
      undoEntry = {
        id: randomUUID(),
        label: ACTION_UNDO_LABELS.reset_card,
        cardId: detail.card.id,
        action: {
          kind: "review",
          reviewId: persistedReviewId,
        },
      };
      break;
    }

    case "trash_note": {
      const activeNoteCardIds = detail.siblings
        .filter((c) => c.trashedAt === null)
        .map((c) => c.id);

      cmdRes = ctx.run(
        {
          type: "note.trash",
          payload: { id: detail.note.id },
        },
        { operationId: operationId, baseRevision: baseRevision, now: now },
      );
      if (!cmdRes.ok) {
        return mapCommandFailure(cmdRes);
      }

      affectedCardIds = activeNoteCardIds;
      undoEntry = {
        id: randomUUID(),
        label: ACTION_UNDO_LABELS.trash_note,
        cardId: detail.card.id,
        action: {
          kind: "note_restore",
          noteId: detail.note.id,
        },
      };
      break;
    }

    case "bury_card":
    case "bury_note":
    case "suspend_card":
    case "suspend_note": {
      let targets: readonly Card[];
      if (action === "bury_card" || action === "suspend_card") {
        targets = [detail.card];
      } else if (action === "bury_note") {
        targets = detail.siblings.filter((c) => c.trashedAt === null && !c.scheduling.suspended);
        if (targets.length === 0) {
          targets = [detail.card];
        }
      } else {
        targets = detail.siblings.filter((c) => c.trashedAt === null);
      }

      const isBury = action === "bury_card" || action === "bury_note";
      const snapshots: { readonly cardId: string; readonly previousScheduling: SchedulingState }[] =
        [];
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

      cmdRes = ctx.run(
        {
          type: "card.batch_update_scheduling",
          payload: { updates },
        },
        { operationId: operationId, baseRevision: baseRevision, now: now },
      );
      if (!cmdRes.ok) {
        return mapCommandFailure(cmdRes);
      }

      affectedCardIds = updates.map((u) => u.id);
      undoEntry = {
        id: randomUUID(),
        label: ACTION_UNDO_LABELS[action],
        cardId: detail.card.id,
        action: {
          kind: "scheduling_restore",
          actionKind: action,
          snapshots,
        },
      };
      break;
    }

    default: {
      const exhaustive: never = action;
      throw new Error(`Unhandled StudyCardActionKind: ${String(exhaustive)}`);
    }
  }

  const nextSessionRes = await loadNextSessionOrError(
    ctx,
    {
      deckId: input.deckId,
      filteredDeckId: input.filteredDeckId,
      studyEarly: input.studyEarly,
      now,
    },
    mediaSigning,
  );
  if (!nextSessionRes.ok) {
    return nextSessionRes;
  }

  return {
    ok: true,
    status: 200,
    data: {
      action,
      affectedCardIds,
      undoEntry,
      nextSession: nextSessionRes.session,
    },
    receipt: cmdRes.receipt,
  };
}

export async function undoStudyAction(
  ctx: CollectionContext,
  input: UndoStudyActionRequest,
  mediaSigning?: StudyMediaSigningContext,
): Promise<CollectionMutationResult<UndoStudyActionData>> {
  const { database, userId } = ctx;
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
  let cmdRes: DomainCommandResult;

  if (input.entry.action.kind === "review") {
    const reviewRow = loadReviewById(ctx.database, ctx.collectionId, input.entry.action.reviewId);
    if (!reviewRow) {
      return {
        ok: false,
        status: 404,
        code: "ENTITY_NOT_FOUND",
        error: `Review "${input.entry.action.reviewId}" not found.`,
      };
    }
    restoredCardId = reviewRow.cardId ?? restoredCardId;
    cmdRes = ctx.run(
      {
        type: "review.undo",
        payload: {
          reviewId: input.entry.action.reviewId,
          undoneAt: now,
        },
      },
      { operationId: operationId, baseRevision: baseRevision, now: now },
    );
  } else if (input.entry.action.kind === "note_restore") {
    cmdRes = ctx.run(
      {
        type: "note.restore",
        payload: { id: input.entry.action.noteId },
      },
      { operationId: operationId, baseRevision: baseRevision, now: now },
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
    cmdRes = ctx.run(
      {
        type: "card.batch_update_scheduling",
        payload: {
          updates: input.entry.action.snapshots.map((snapshot) => ({
            id: snapshot.cardId,
            scheduling: snapshot.previousScheduling,
          })),
        },
      },
      { operationId: operationId, baseRevision: baseRevision, now: now },
    );
  }

  if (!cmdRes.ok) {
    return mapCommandFailure(cmdRes);
  }

  const nextSessionRes = await loadNextSessionOrError(
    ctx,
    {
      deckId: input.deckId,
      filteredDeckId: input.filteredDeckId,
      studyEarly: input.studyEarly,
      preferredCardId: restoredCardId ?? undefined,
      now,
    },
    mediaSigning,
  );
  if (!nextSessionRes.ok) {
    return nextSessionRes;
  }

  return {
    ok: true,
    status: 200,
    data: {
      undoneLabel: input.entry.label,
      restoredCardId,
      nextSession: nextSessionRes.session,
    },
    receipt: cmdRes.receipt,
  };
}
