import { randomUUID } from "node:crypto";
import { loadCardStudyDetail } from "@openstudy/db";
import {
  type DomainCommand,
  type DomainCommandReceipt,
  type DomainCommandResult,
  RATING_LABELS,
} from "@openstudy/domain";
import type { CollectionContext, CommandRunOptions } from "../collection-context";
import { mapCommandFailure } from "../route-helpers";
import type {
  CollectionMutationResult,
  RateStudyCardData,
  RateStudyCardRequest,
  StudyCardActionData,
  StudyCardActionKind,
  StudyCardActionRequest,
  StudySessionData,
  StudyUndoActionPayload,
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

/** Run options for a study request: the client's operation ID and checkpoint, at `now`. */
function studyRunOptions(
  input: { readonly operationId?: string; readonly baseRevision?: number | null },
  now: number,
): CommandRunOptions {
  return { operationId: input.operationId, baseRevision: input.baseRevision ?? null, now };
}

/** A command the Card's current state refuses is a conflict with that state, not bad input. */
function mapStudyCommandFailure(cmdRes: Extract<DomainCommandResult, { ok: false }>) {
  const failure = mapCommandFailure(cmdRes);
  return cmdRes.code === "INVARIANT_VIOLATION" ? { ...failure, status: 409 } : failure;
}

export async function rateStudyCard(
  ctx: CollectionContext,
  input: RateStudyCardRequest,
  mediaSigning?: StudyMediaSigningContext,
): Promise<CollectionMutationResult<RateStudyCardData>> {
  const now = input.now ?? ctx.now;
  const cmdRes = ctx.run(
    {
      type: "review.rate",
      payload: {
        cardId: input.cardId,
        rating: input.rating,
        durationMs: input.durationMs,
        attemptId: input.attemptId ?? null,
        filteredDeckId: input.filteredDeckId ?? null,
        // A Filtered Deck rating has no queue check, so it names no target Deck.
        targetDeckId: input.filteredDeckId ? null : (input.deckId ?? null),
        studyEarly: input.studyEarly === true,
      },
    },
    studyRunOptions(input, now),
  );
  if (!cmdRes.ok) return mapStudyCommandFailure(cmdRes);
  const rated = cmdRes.receipt.reviewRating;
  if (!rated) throw new Error("A review.rate receipt has no reviewRating.");

  const reviewId = cmdRes.receipt.entityIds[0];
  if (!reviewId) throw new Error("A review.rate receipt has no Review ID.");
  const undoEntry: StudyUndoEntry = {
    id: randomUUID(),
    label: `Undo rating (${RATING_LABELS[input.rating]})`,
    cardId: input.cardId,
    action: { kind: "review", reviewId },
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
      reviewId,
      cardId: input.cardId,
      rating: input.rating,
      ...rated,
      undoEntry,
      nextSession: nextSessionRes.session,
    },
    receipt: cmdRes.receipt,
  };
}

type CardActionCommand = Extract<
  DomainCommand,
  { type: "card.bury" | "card.suspend" | "card.set_due_date" | "card.reset" }
>;

/** The command for a Scheduling State action: the user's intent only; the handler plans it. */
function cardActionCommand(
  action: Exclude<StudyCardActionKind, "trash_note">,
  input: StudyCardActionRequest,
): CardActionCommand | { readonly invalid: string } {
  const cardId = input.cardId;
  switch (action) {
    case "bury_card":
    case "bury_note":
      return {
        type: "card.bury",
        payload: { cardId, scope: action === "bury_card" ? "card" : "note" },
      };
    case "suspend_card":
    case "suspend_note":
      return {
        type: "card.suspend",
        payload: { cardId, scope: action === "suspend_card" ? "card" : "note" },
      };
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
          invalid: "Valid setDueDate offsets (minOffsetDays <= maxOffsetDays) are required.",
        };
      }
      return {
        type: "card.set_due_date",
        payload: {
          cardIds: [cardId],
          minOffsetDays: spec.minOffsetDays,
          maxOffsetDays: spec.maxOffsetDays,
          updateInterval: Boolean(spec.updateInterval),
        },
      };
    }
    case "reset_card":
      return {
        type: "card.reset",
        payload: {
          cardIds: [cardId],
          restoreNewPosition: input.resetCard?.restoreNewPosition ?? true,
          resetCounts: input.resetCard?.resetCounts ?? false,
        },
      };
    default: {
      const exhaustive: never = action;
      throw new Error(`Unhandled StudyCardActionKind: ${String(exhaustive)}`);
    }
  }
}

/** What a successful action's receipt says it changed, and how to undo it. */
function cardActionOutcome(
  command: CardActionCommand,
  input: StudyCardActionRequest,
  entityIds: readonly string[],
): { readonly affectedCardIds: readonly string[]; readonly undo: StudyUndoActionPayload } {
  switch (command.type) {
    case "card.bury":
      return { affectedCardIds: entityIds, undo: { kind: "unbury", cardIds: entityIds } };
    case "card.suspend":
      return { affectedCardIds: entityIds, undo: { kind: "unsuspend", cardIds: entityIds } };
    case "card.set_due_date":
    case "card.reset": {
      // `[reviewId, cardId]`: the manual Review records the Scheduling State it replaced.
      const reviewId = entityIds[0];
      if (!reviewId) throw new Error(`A ${command.type} receipt has no Review ID.`);
      return { affectedCardIds: [input.cardId], undo: { kind: "review", reviewId } };
    }
  }
}

/**
 * Moves the studied Card's Note to Trash. The Card's Note is read in the same transaction as
 * the write, so the Cards reported are the ones the Note took to Trash.
 */
function trashStudiedNote(
  ctx: CollectionContext,
  input: StudyCardActionRequest,
  runOptions: CommandRunOptions,
):
  | {
      readonly ok: true;
      readonly receipt: DomainCommandReceipt;
      readonly noteId: string;
      readonly affectedCardIds: readonly string[];
    }
  | Extract<CollectionMutationResult<never>, { ok: false }> {
  return ctx.atomically(() => {
    const detail = loadCardStudyDetail(ctx.database, ctx.collectionId, input.cardId);
    if (!detail || detail.card.trashedAt !== null) {
      return {
        ok: false,
        status: 404,
        code: "ENTITY_NOT_FOUND",
        error: `Active Card "${input.cardId}" not found.`,
      } as const;
    }
    const cmdRes = ctx.run({ type: "note.trash", payload: { id: detail.note.id } }, runOptions);
    if (!cmdRes.ok) return mapCommandFailure(cmdRes);
    return {
      ok: true,
      receipt: cmdRes.receipt,
      noteId: detail.note.id,
      affectedCardIds: detail.siblings.map(({ id }) => id),
    } as const;
  });
}

export async function applyStudyCardAction(
  ctx: CollectionContext,
  input: StudyCardActionRequest,
  mediaSigning?: StudyMediaSigningContext,
): Promise<CollectionMutationResult<StudyCardActionData>> {
  const now = input.now ?? ctx.now;
  const runOptions = studyRunOptions(input, now);

  let receipt: DomainCommandReceipt;
  let affectedCardIds: readonly string[];
  let undo: StudyUndoActionPayload;
  if (input.action === "trash_note") {
    const trashed = trashStudiedNote(ctx, input, runOptions);
    if (!trashed.ok) return trashed;
    receipt = trashed.receipt;
    affectedCardIds = trashed.affectedCardIds;
    undo = { kind: "note_restore", noteId: trashed.noteId };
  } else {
    const command = cardActionCommand(input.action, input);
    if ("invalid" in command) {
      return { ok: false, status: 400, code: "INVALID_COMMAND", error: command.invalid };
    }
    const cmdRes = ctx.run(command, runOptions);
    if (!cmdRes.ok) return mapStudyCommandFailure(cmdRes);
    receipt = cmdRes.receipt;
    ({ affectedCardIds, undo } = cardActionOutcome(command, input, receipt.entityIds));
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
      action: input.action,
      affectedCardIds,
      undoEntry: {
        id: randomUUID(),
        label: ACTION_UNDO_LABELS[input.action],
        cardId: input.cardId,
        action: undo,
      },
      nextSession: nextSessionRes.session,
    },
    receipt,
  };
}

/** The command that undoes a study action: names what to undo; the handler plans the restore. */
function undoCommand(action: StudyUndoActionPayload, now: number): DomainCommand {
  switch (action.kind) {
    case "review":
      return { type: "review.undo", payload: { reviewId: action.reviewId, undoneAt: now } };
    case "note_restore":
      return { type: "note.restore", payload: { id: action.noteId } };
    case "unbury":
      return { type: "card.unbury", payload: { cardIds: action.cardIds } };
    case "unsuspend":
      return { type: "card.unsuspend", payload: { cardIds: action.cardIds } };
  }
}

export async function undoStudyAction(
  ctx: CollectionContext,
  input: UndoStudyActionRequest,
  mediaSigning?: StudyMediaSigningContext,
): Promise<CollectionMutationResult<UndoStudyActionData>> {
  const now = input.now ?? ctx.now;
  const { action } = input.entry;
  const cmdRes = ctx.run(undoCommand(action, now), studyRunOptions(input, now));
  if (!cmdRes.ok) {
    return mapCommandFailure(cmdRes);
  }
  // `review.undo` names the Review's Card second when the Card still exists.
  const restoredCardId =
    (action.kind === "review" ? cmdRes.receipt.entityIds[1] : undefined) ??
    (input.entry.cardId || null);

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
