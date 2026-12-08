import type { DomainCommand, ReviewKind, StudyDay } from "@openstudy/domain";
import { and, eq, inArray } from "drizzle-orm";
import { noteEdit } from "../replica-history";
import { attempts, cards, filteredDecks, noteTags, reviews } from "../schema";
import {
  type CommandExecutionContext,
  CommandExecutionError,
  type CommandHandlerMap,
  captureReviewTransition,
  schedulingColumns,
  upsertCollectionTag,
} from "./shared";

type ReviewRecord = Extract<DomainCommand, { type: "review.record" }>["payload"];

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

export const ratingCommandHandlers: CommandHandlerMap<"review.record"> = {
  "review.record": recordReview,
};
