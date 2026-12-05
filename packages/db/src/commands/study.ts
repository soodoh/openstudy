import type { ReviewStateBeforeSnapshot } from "@openstudy/domain";
import { and, eq, inArray } from "drizzle-orm";
import { attempts, cards, decks, filteredDecks, noteTags, reviews, tags } from "../schema";
import {
  CommandExecutionError,
  type CommandHandlerMap,
  schedulingColumns,
  upsertCollectionTag,
} from "./shared";

export const studyCommandHandlers: CommandHandlerMap<
  | "card.update_scheduling"
  | "card.batch_update_scheduling"
  | "attempt.create"
  | "review.record"
  | "review.undo"
> = {
  "card.update_scheduling"({ connection, collectionId, now }, payload) {
    const { id, deckId, scheduling } = payload;
    const target = connection.db
      .select({ id: cards.id })
      .from(cards)
      .where(and(eq(cards.collectionId, collectionId), eq(cards.id, id)))
      .get();
    if (!target) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Card "${id}" not found.`);
    }
    if (deckId !== undefined) {
      const deck = connection.db
        .select({ id: decks.id, trashedAt: decks.trashedAt })
        .from(decks)
        .where(and(eq(decks.collectionId, collectionId), eq(decks.id, deckId)))
        .get();
      if (!deck || deck.trashedAt !== null) {
        throw new CommandExecutionError(
          "ENTITY_NOT_FOUND",
          `Active Home Deck "${deckId}" not found in Collection.`,
        );
      }
    }

    connection.db
      .update(cards)
      .set({
        ...(deckId !== undefined ? { deckId } : {}),
        ...schedulingColumns(scheduling),
        updatedAt: now,
      })
      .where(and(eq(cards.collectionId, collectionId), eq(cards.id, id)))
      .run();
    return [id];
  },

  "card.batch_update_scheduling"({ connection, collectionId, now }, payload) {
    const touchedIds: string[] = [];
    for (const update of payload.updates) {
      const target = connection.db
        .select({ id: cards.id })
        .from(cards)
        .where(and(eq(cards.collectionId, collectionId), eq(cards.id, update.id)))
        .get();
      if (!target) {
        throw new CommandExecutionError("ENTITY_NOT_FOUND", `Card "${update.id}" not found.`);
      }
      connection.db
        .update(cards)
        .set({
          ...schedulingColumns(update.scheduling),
          updatedAt: now,
        })
        .where(and(eq(cards.collectionId, collectionId), eq(cards.id, update.id)))
        .run();
      touchedIds.push(update.id);
    }
    return touchedIds;
  },

  "attempt.create"({ connection, collectionId, now }, payload) {
    const { id, cardId, seed, submittedAnswer, gradingResult, createdAt } = payload;
    const existing = connection.db
      .select({ id: attempts.id })
      .from(attempts)
      .where(eq(attempts.id, id))
      .get();
    if (existing) {
      throw new CommandExecutionError("ENTITY_ALREADY_EXISTS", `Attempt "${id}" already exists.`);
    }
    const card = connection.db
      .select({ id: cards.id })
      .from(cards)
      .where(and(eq(cards.collectionId, collectionId), eq(cards.id, cardId)))
      .get();
    if (!card) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Card "${cardId}" not found.`);
    }

    connection.db
      .insert(attempts)
      .values({
        id,
        collectionId,
        cardId,
        seed,
        submittedAnswer,
        gradingResultJson: JSON.stringify(gradingResult),
        createdAt: createdAt ?? now,
      })
      .run();
    return [id];
  },

  "review.record"(ctx, payload) {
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
      burySiblings,
      addLeechTagToNote,
    } = payload;

    const existing = connection.db
      .select({ id: reviews.id })
      .from(reviews)
      .where(eq(reviews.id, id))
      .get();
    if (existing) {
      throw new CommandExecutionError("ENTITY_ALREADY_EXISTS", `Review "${id}" already exists.`);
    }

    const card = connection.db
      .select({ id: cards.id, noteId: cards.noteId, trashedAt: cards.trashedAt })
      .from(cards)
      .where(and(eq(cards.collectionId, collectionId), eq(cards.id, cardId)))
      .get();
    if (!card || card.trashedAt !== null) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Active Card "${cardId}" not found.`);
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
    if (burySiblings && burySiblings.cardIds.length > 0) {
      connection.db
        .update(cards)
        .set({
          buriedUntilDay: burySiblings.untilDay,
          buryKind: "sibling",
          updatedAt: now,
        })
        .where(
          and(
            eq(cards.collectionId, collectionId),
            eq(cards.noteId, card.noteId),
            inArray(cards.id, [...burySiblings.cardIds]),
          ),
        )
        .run();
    }

    // 4. Optionally attach idempotent `leech` Tag to the Card's Note
    if (addLeechTagToNote) {
      const leechTagId = upsertCollectionTag(ctx, "leech");
      connection.db
        .insert(noteTags)
        .values({
          collectionId,
          noteId: card.noteId,
          tagId: leechTagId,
        })
        .onConflictDoNothing()
        .run();
    }

    return [id, cardId];
  },

  "review.undo"({ connection, collectionId, now }, payload) {
    const { reviewId, undoneAt } = payload;
    const reviewRow = connection.db
      .select()
      .from(reviews)
      .where(and(eq(reviews.collectionId, collectionId), eq(reviews.id, reviewId)))
      .get();
    if (!reviewRow) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Review "${reviewId}" not found.`);
    }
    if (reviewRow.undoneAt !== null) {
      throw new CommandExecutionError(
        "INVARIANT_VIOLATION",
        `Review "${reviewId}" has already been undone.`,
      );
    }

    let snapshot: ReviewStateBeforeSnapshot;
    try {
      snapshot = JSON.parse(reviewRow.stateBeforeJson) as ReviewStateBeforeSnapshot;
    } catch {
      throw new CommandExecutionError(
        "INVARIANT_VIOLATION",
        `Review "${reviewId}" has an unreadable stateBefore snapshot.`,
      );
    }

    const effectiveUndoneAt = undoneAt ?? now;

    // Soft-retract Review (never hard-delete per ADR-0007 & ADR-0014)
    connection.db
      .update(reviews)
      .set({ undoneAt: effectiveUndoneAt })
      .where(and(eq(reviews.collectionId, collectionId), eq(reviews.id, reviewId)))
      .run();

    const touchedIds = [reviewId];

    if (reviewRow.cardId !== null) {
      const cardRow = connection.db
        .select({ id: cards.id, noteId: cards.noteId })
        .from(cards)
        .where(and(eq(cards.collectionId, collectionId), eq(cards.id, reviewRow.cardId)))
        .get();

      if (cardRow) {
        let restoredScheduling = snapshot.scheduling;
        if (restoredScheduling.filteredDeckId !== null) {
          const fdExists = connection.db
            .select({ id: filteredDecks.id })
            .from(filteredDecks)
            .where(
              and(
                eq(filteredDecks.collectionId, collectionId),
                eq(filteredDecks.id, restoredScheduling.filteredDeckId),
              ),
            )
            .get();
          if (!fdExists) {
            restoredScheduling = {
              ...restoredScheduling,
              filteredDeckId: null,
              filteredOrder: null,
              filteredCramDueAt: null,
            };
          }
        }

        connection.db
          .update(cards)
          .set({
            ...schedulingColumns(restoredScheduling),
            updatedAt: now,
          })
          .where(and(eq(cards.collectionId, collectionId), eq(cards.id, cardRow.id)))
          .run();
        touchedIds.push(cardRow.id);

        if (snapshot.buriedSiblingIds.length > 0) {
          connection.db
            .update(cards)
            .set({
              buriedUntilDay: null,
              buryKind: null,
              updatedAt: now,
            })
            .where(
              and(
                eq(cards.collectionId, collectionId),
                eq(cards.noteId, cardRow.noteId),
                eq(cards.buryKind, "sibling"),
                inArray(cards.id, [...snapshot.buriedSiblingIds]),
              ),
            )
            .run();
        }

        if (snapshot.addedLeechTag) {
          const leechTag = connection.db
            .select({ id: tags.id })
            .from(tags)
            .where(and(eq(tags.collectionId, collectionId), eq(tags.nameNormalized, "leech")))
            .get();
          if (leechTag) {
            connection.db
              .delete(noteTags)
              .where(
                and(
                  eq(noteTags.collectionId, collectionId),
                  eq(noteTags.noteId, cardRow.noteId),
                  eq(noteTags.tagId, leechTag.id),
                ),
              )
              .run();
          }
        }
      }
    }

    return touchedIds;
  },
};
