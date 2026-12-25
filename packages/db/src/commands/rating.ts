import { randomUUID } from "node:crypto";
import type {
  Card,
  DomainCommand,
  Note,
  ReviewKind,
  ReviewRating,
  StudyDay,
} from "@openstudy/domain";
import {
  buildScheduleContextForCard,
  type ScheduleFilteredDeckReviewResult,
  type ScheduleReviewResult,
  scheduleFilteredDeckReview,
  scheduleReview,
} from "@openstudy/scheduler";
import { and, eq, inArray } from "drizzle-orm";
import { noteEdit } from "../replica-history";
import { attempts, cards, filteredDecks, noteTags, reviews } from "../schema";
import {
  type CollectionStudySnapshot,
  loadCardStudyDetail,
  loadCollectionStudySnapshot,
} from "../study-queries";
import { isRatingAdmitted, ratingDecksAvailable } from "./rating-admission";
import {
  type CommandExecutionContext,
  CommandExecutionError,
  type CommandHandlerMap,
  captureReviewTransition,
  schedulingColumns,
  upsertCollectionTag,
} from "./shared";

type ReviewRecord = Extract<DomainCommand, { type: "review.record" }>["payload"];

/** The Card being rated and the Collection state the rating is scheduled against. */
export interface RatingSubject {
  /** The answer time: the Study Day, Deck rules and day load resolve at this instant. */
  readonly reviewedAt: number;
  readonly snapshot: CollectionStudySnapshot;
  readonly card: Card;
  readonly note: Note;
  readonly siblings: readonly Card[];
}

/**
 * Loads a rating's subject inside the command transaction, at the answer time. Returns null
 * when the Card, its Note or the Collection does not exist. Never throws. A trashed Card or
 * Note is still loaded: the caller decides how to refuse it.
 */
export function loadRatingSubject(
  ctx: CommandExecutionContext,
  cardId: string,
  reviewedAt: number,
  timezone?: string,
): RatingSubject | null {
  const snapshot = loadCollectionStudySnapshot(
    ctx.connection,
    ctx.collectionId,
    reviewedAt,
    timezone,
  );
  const detail = loadCardStudyDetail(ctx.connection, ctx.collectionId, cardId);
  if (!snapshot || !detail) return null;
  return { reviewedAt, snapshot, card: detail.card, note: detail.note, siblings: detail.siblings };
}

export interface RatingInput {
  readonly reviewId: string;
  readonly rating: ReviewRating;
  /** Raw answer time; the scheduler caps and rounds it with the Deck Preset's limit. */
  readonly durationMs: number;
  readonly attemptId: string | null;
  /** The Filtered Deck the Card is studied in; null rates it in its Home Deck. */
  readonly filteredDeckId: string | null;
}

export type ScheduledRating = ScheduleReviewResult | ScheduleFilteredDeckReviewResult;

export interface RatedCard {
  readonly reviewId: string;
  /** `[reviewId, cardId]`. */
  readonly entityIds: string[];
  readonly scheduled: ScheduledRating;
}

/**
 * Schedules and writes one rating in the current command transaction: the Review row, the
 * Scheduling State, sibling burial, the leech Tag and replica changes.
 *
 * Order: trashed Card → target Filtered Deck → schedule → `beforeWrite` → `recordReview`.
 * Throws `CommandExecutionError`:
 * - `INVARIANT_VIOLATION` "Cannot rate a trashed Card."
 * - `ENTITY_NOT_FOUND` when the target Filtered Deck does not exist.
 * - anything `recordReview` throws: suspended, buried, Filtered Deck membership, cram or
 *   reschedule mode, Attempt, duplicate Review ID.
 * - anything `beforeWrite` throws; nothing is written before it returns.
 */
export function rateCard(
  ctx: CommandExecutionContext,
  subject: RatingSubject,
  input: RatingInput,
  options?: { readonly beforeWrite?: (scheduled: ScheduledRating) => void },
): RatedCard {
  const { snapshot, card, note, siblings, reviewedAt } = subject;
  if (card.trashedAt !== null) {
    throw new CommandExecutionError("INVARIANT_VIOLATION", "Cannot rate a trashed Card.");
  }
  const target =
    input.filteredDeckId === null
      ? null
      : (snapshot.filteredDecks.find(({ id }) => id === input.filteredDeckId) ?? null);
  if (input.filteredDeckId !== null && !target) {
    throw new CommandExecutionError(
      "ENTITY_NOT_FOUND",
      `Filtered Deck "${input.filteredDeckId}" not found.`,
    );
  }
  const scheduleInput = {
    card,
    rating: input.rating,
    durationMs: input.durationMs,
    context: buildScheduleContextForCard(snapshot, card, reviewedAt),
    siblings,
    noteTags: note.tags,
  };
  const scheduled: ScheduledRating = target
    ? scheduleFilteredDeckReview({ ...scheduleInput, filteredDeck: target })
    : scheduleReview(scheduleInput);
  options?.beforeWrite?.(scheduled);
  const entityIds = recordReview(
    ctx,
    scheduledReviewRecord(scheduled, {
      id: input.reviewId,
      cardId: card.id,
      attemptId: input.attemptId,
      expectedFilteredDeckId: input.filteredDeckId,
    }),
  );
  return { reviewId: input.reviewId, entityIds, scheduled };
}

function scheduledReviewRecord(
  scheduled: ScheduledRating,
  ids: Pick<ReviewRecord, "id" | "cardId" | "attemptId" | "expectedFilteredDeckId">,
): ReviewRecord {
  return {
    ...ids,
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
    ...(scheduled.buriedSiblingIds.length && scheduled.buriedUntilDay
      ? {
          burySiblings: { cardIds: scheduled.buriedSiblingIds, untilDay: scheduled.buriedUntilDay },
        }
      : {}),
    addLeechTagToNote: scheduled.addedLeechTag,
  };
}

interface RateableCardRow {
  readonly suspended: boolean;
  readonly buriedUntilDay: StudyDay | null;
  readonly filteredDeckId: string | null;
}

/** The rules for a rateable Card; `recordReview` runs them against the stored row. */
function assertCardRateable(
  card: RateableCardRow,
  at: {
    readonly studyDay: StudyDay;
    readonly expectedFilteredDeckId: string | null | undefined;
    readonly kind: ReviewKind;
  },
): void {
  if (card.suspended) {
    throw new CommandExecutionError("INVARIANT_VIOLATION", "Cannot rate a suspended Card.");
  }
  if (card.buriedUntilDay !== null && card.buriedUntilDay >= at.studyDay) {
    throw new CommandExecutionError("INVARIANT_VIOLATION", "Cannot rate a buried Card.");
  }
  if (
    at.expectedFilteredDeckId !== undefined &&
    at.expectedFilteredDeckId !== card.filteredDeckId
  ) {
    throw new CommandExecutionError(
      "INVARIANT_VIOLATION",
      at.expectedFilteredDeckId !== null
        ? "Card is not currently in this Filtered Deck."
        : "Cannot rate a Card currently in a Filtered Deck outside that Filtered Deck.",
    );
  }
  if (at.kind === "cram" && card.filteredDeckId === null) {
    throw new CommandExecutionError(
      "INVARIANT_VIOLATION",
      "Cannot record a cram Review on a Card outside a Filtered Deck.",
    );
  }
}

/**
 * The one write of a Review and its effects: the Review row, the Card's Scheduling State,
 * sibling burial, the leech Tag and replica changes. Also the `review.record` handler.
 * Returns `[reviewId, cardId]`.
 */
export function recordReview(ctx: CommandExecutionContext, record: ReviewRecord): string[] {
  const { connection, collectionId, now } = ctx;
  const {
    id,
    cardId,
    attemptId,
    reviewedAt,
    studyDay,
    kind,
    rating,
    durationMs,
    cardStateBefore,
    scheduledDaysBefore,
    elapsedDays,
    stateBefore,
    nextScheduling,
    expectedFilteredDeckId,
    burySiblings,
    addLeechTagToNote,
  } = record;

  const existing = connection.db
    .select({ id: reviews.id })
    .from(reviews)
    .where(eq(reviews.id, id))
    .get();
  if (existing) {
    throw new CommandExecutionError("ENTITY_ALREADY_EXISTS", `Review "${id}" already exists.`);
  }

  const card = connection.db
    .select({
      id: cards.id,
      noteId: cards.noteId,
      trashedAt: cards.trashedAt,
      suspended: cards.suspended,
      buriedUntilDay: cards.buriedUntilDay,
      filteredDeckId: cards.filteredDeckId,
    })
    .from(cards)
    .where(and(eq(cards.collectionId, collectionId), eq(cards.id, cardId)))
    .get();
  if (!card || card.trashedAt !== null) {
    throw new CommandExecutionError("ENTITY_NOT_FOUND", `Active Card "${cardId}" not found.`);
  }

  assertCardRateable(card, { studyDay, expectedFilteredDeckId, kind });

  if (card.filteredDeckId !== null) {
    const fd = connection.db
      .select({ id: filteredDecks.id, reschedule: filteredDecks.reschedule })
      .from(filteredDecks)
      .where(
        and(
          eq(filteredDecks.collectionId, collectionId),
          eq(filteredDecks.id, card.filteredDeckId),
        ),
      )
      .get();
    if (!fd) {
      throw new CommandExecutionError(
        "INVARIANT_VIOLATION",
        `Filtered Deck "${card.filteredDeckId}" not found in Collection.`,
      );
    }
    if (!fd.reschedule && kind !== "cram") {
      throw new CommandExecutionError(
        "INVARIANT_VIOLATION",
        "Filtered Deck in cram mode requires a cram Review.",
      );
    }
    if (fd.reschedule && kind === "cram") {
      throw new CommandExecutionError(
        "INVARIANT_VIOLATION",
        "Filtered Deck in reschedule mode cannot record a cram Review.",
      );
    }
  }

  if (attemptId !== null) {
    const attemptRow = connection.db
      .select({ id: attempts.id, cardId: attempts.cardId })
      .from(attempts)
      .where(and(eq(attempts.collectionId, collectionId), eq(attempts.id, attemptId)))
      .get();
    if (!attemptRow) {
      throw new CommandExecutionError(
        "ENTITY_NOT_FOUND",
        `Attempt "${attemptId}" not found in Collection.`,
      );
    }
    if (attemptRow.cardId !== cardId) {
      throw new CommandExecutionError(
        "INVARIANT_VIOLATION",
        `Attempt "${attemptId}" does not belong to Card "${cardId}".`,
      );
    }
  }

  // 1. Insert immutable append-only Review
  connection.db
    .insert(reviews)
    .values({
      id,
      collectionId,
      cardId,
      attemptId,
      reviewedAt,
      studyDay,
      kind,
      rating,
      durationMs,
      cardStateBefore,
      scheduledDaysBefore,
      elapsedDays,
      undoneAt: null,
      stateBeforeJson: JSON.stringify(stateBefore),
      nativeTransition:
        rating === null
          ? null
          : captureReviewTransition("rate", nextScheduling, card.filteredDeckId !== null),
    })
    .run();

  // 2. Update Card Scheduling State
  connection.db
    .update(cards)
    .set({
      ...schedulingColumns(nextScheduling),
      updatedAt: now,
    })
    .where(and(eq(cards.collectionId, collectionId), eq(cards.id, cardId)))
    .run();

  // 3. Optionally bury eligible Sibling Cards of the same Note
  const buried = burySiblings?.cardIds.length
    ? connection.db
        .update(cards)
        .set({ buriedUntilDay: burySiblings.untilDay, buryKind: "sibling", updatedAt: now })
        .where(
          and(
            eq(cards.collectionId, collectionId),
            eq(cards.noteId, card.noteId),
            inArray(cards.id, [...burySiblings.cardIds]),
          ),
        )
        .returning({ id: cards.id })
        .all()
    : [];

  // 4. Optionally attach idempotent `leech` Tag to the Card's Note
  let addedTagId: string | undefined;
  if (addLeechTagToNote) {
    const { id: leechTagId } = upsertCollectionTag(ctx, "leech");
    addedTagId = connection.db
      .insert(noteTags)
      .values({
        collectionId,
        noteId: card.noteId,
        tagId: leechTagId,
      })
      .onConflictDoNothing()
      .returning({ id: noteTags.tagId })
      .get()?.id;
  }

  ctx.recordReplicaChanges({
    noteIds: addedTagId ? [card.noteId] : [],
    cardIds: [cardId, ...buried.map(({ id }) => id)],
    tagIds: addedTagId ? [addedTagId] : [],
    ...(addedTagId ? { noteEdits: [noteEdit.tags(card.noteId, ["leech"])] } : {}),
  });
  return [id, cardId];
}

export const ratingCommandHandlers: CommandHandlerMap<"review.record" | "review.rate"> = {
  "review.record": recordReview,

  "review.rate"(ctx, payload) {
    const subject = loadRatingSubject(ctx, payload.cardId, ctx.now);
    if (!subject) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Card "${payload.cardId}" not found.`);
    }
    const { targetDeckId, studyEarly, filteredDeckId } = payload;
    const { entityIds, scheduled } = rateCard(
      ctx,
      subject,
      {
        reviewId: randomUUID(),
        rating: payload.rating,
        durationMs: payload.durationMs,
        attemptId: payload.attemptId,
        filteredDeckId,
      },
      {
        // A Filtered Deck rating keeps the membership and mode checks of `recordReview`.
        beforeWrite: ({ studyDay }) => {
          if (filteredDeckId !== null) return;
          if (targetDeckId === null) {
            throw new CommandExecutionError(
              "INVARIANT_VIOLATION",
              "A Home Deck rating needs a target Deck.",
            );
          }
          // The Card's own state refuses first, so those errors keep their code.
          assertCardRateable(subject.card.scheduling, {
            studyDay,
            expectedFilteredDeckId: null,
            kind: "review",
          });
          const { snapshot, card } = subject;
          if (
            !ratingDecksAvailable(snapshot, card, targetDeckId) ||
            !isRatingAdmitted({
              snapshot,
              card,
              targetDeckId,
              studyEarly,
              now: ctx.now,
              studyDayContext: buildScheduleContextForCard(snapshot, card, ctx.now).studyDayContext,
            })
          ) {
            throw new CommandExecutionError(
              "CARD_NOT_ELIGIBLE",
              "This Card is no longer due in the Deck being studied.",
            );
          }
        },
      },
    );
    ctx.recordReviewOutcome({
      reviewRating: {
        studyDay: scheduled.studyDay,
        durationMs: scheduled.durationMs,
        nextScheduling: scheduled.nextScheduling,
        buriedSiblingIds: scheduled.buriedSiblingIds,
        leechTriggered: scheduled.leechTriggered,
        leechActionApplied: scheduled.leechActionApplied,
        addedLeechTag: scheduled.addedLeechTag,
      },
    });
    return entityIds;
  },
};
