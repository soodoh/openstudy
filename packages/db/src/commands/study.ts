import { randomUUID } from "node:crypto";
import type { BulkCardStateAction, ReviewStateBeforeSnapshot } from "@openstudy/domain";
import {
  buryCard,
  planResetCard,
  planSetDueDate,
  suspendCard,
  unburyCard,
  unsuspendCard,
} from "@openstudy/scheduler";
import { and, eq, inArray } from "drizzle-orm";
import { computeStudyDay } from "../deck-counts";
import { noteEdit } from "../replica-history";
import { mapCardRow } from "../row-mappers";
import {
  attempts,
  cards,
  collections,
  decks,
  filteredDecks,
  noteTags,
  reviews,
  tags,
} from "../schema";
import {
  CommandExecutionError,
  type CommandHandlerMap,
  captureReviewTransition,
  nextNewCardPosition,
  schedulingColumns,
  upsertCollectionTag,
} from "./shared";

function applyBulkCardStateTransition(
  action: BulkCardStateAction,
  scheduling: ReturnType<typeof mapCardRow>["scheduling"],
  studyDay: string,
) {
  switch (action) {
    case "suspend":
      return suspendCard(scheduling);
    case "unsuspend":
      return unsuspendCard(scheduling);
    case "bury":
      // Respect ADR-0006 orthogonal invariant: suspended cards remain suspended without burial
      return scheduling.suspended ? scheduling : buryCard(scheduling, studyDay, "manual");
    case "unbury":
      return unburyCard(scheduling);
    default: {
      const exhaustive: never = action;
      return exhaustive;
    }
  }
}

export const studyCommandHandlers: CommandHandlerMap<
  | "card.update_scheduling"
  | "card.batch_update_scheduling"
  | "card.set_due_date"
  | "card.reset"
  | "card.bulk_change_home_deck"
  | "card.bulk_set_state"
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

  "card.set_due_date"({ connection, collectionId, now }, payload) {
    const { cardIds, minOffsetDays, maxOffsetDays, updateInterval, reviewIds } = payload;
    const colRow = connection.db
      .select({ timezone: collections.timezone, dayRolloverHour: collections.dayRolloverHour })
      .from(collections)
      .where(eq(collections.id, collectionId))
      .get();
    if (!colRow) {
      throw new CommandExecutionError("COLLECTION_NOT_FOUND", "Collection not found.");
    }

    const currentStudyDay = computeStudyDay(now, colRow.timezone, colRow.dayRolloverHour);
    const cardRows = connection.db
      .select()
      .from(cards)
      .where(and(eq(cards.collectionId, collectionId), inArray(cards.id, [...cardIds])))
      .all();

    const byId = new Map(cardRows.map((row) => [row.id, row]));
    for (const cardId of cardIds) {
      const row = byId.get(cardId);
      if (!row || row.trashedAt !== null) {
        throw new CommandExecutionError("ENTITY_NOT_FOUND", `Active Card "${cardId}" not found.`);
      }
    }

    const createdReviewIds: string[] = [];
    for (let i = 0; i < cardIds.length; i += 1) {
      const cardId = cardIds[i];
      if (!cardId) continue;
      const rawRow = byId.get(cardId);
      if (!rawRow) continue;
      const mapped = mapCardRow(rawRow);
      const reviewId = reviewIds?.[i] ?? randomUUID();

      const existingRev = connection.db
        .select({ id: reviews.id })
        .from(reviews)
        .where(eq(reviews.id, reviewId))
        .get();
      if (existingRev) {
        throw new CommandExecutionError(
          "ENTITY_ALREADY_EXISTS",
          `Review "${reviewId}" already exists.`,
        );
      }

      const planned = planSetDueDate({
        cardId: mapped.id,
        scheduling: mapped.scheduling,
        currentStudyDay,
        now,
        minOffsetDays,
        maxOffsetDays,
        updateInterval,
      });

      const stateBefore: ReviewStateBeforeSnapshot = {
        scheduling: mapped.scheduling,
        buriedSiblingIds: [],
        addedLeechTag: false,
      };

      connection.db
        .insert(reviews)
        .values({
          id: reviewId,
          collectionId,
          cardId: mapped.id,
          attemptId: null,
          reviewedAt: now,
          studyDay: currentStudyDay,
          kind: "manual",
          rating: null,
          durationMs: 0,
          cardStateBefore: mapped.scheduling.state,
          scheduledDaysBefore: mapped.scheduling.scheduledDays,
          elapsedDays: null,
          undoneAt: null,
          stateBeforeJson: JSON.stringify(stateBefore),
          nativeTransition: captureReviewTransition("set_due", planned.nextScheduling),
        })
        .run();

      connection.db
        .update(cards)
        .set({
          ...schedulingColumns(planned.nextScheduling),
          updatedAt: now,
        })
        .where(and(eq(cards.collectionId, collectionId), eq(cards.id, mapped.id)))
        .run();

      createdReviewIds.push(reviewId);
    }

    return [...createdReviewIds, ...cardIds];
  },

  "card.reset"(ctx, payload) {
    const { connection, collectionId, now } = ctx;
    const { cardIds, restoreNewPosition, resetCounts, reviewIds } = payload;

    const colRow = connection.db
      .select({ timezone: collections.timezone, dayRolloverHour: collections.dayRolloverHour })
      .from(collections)
      .where(eq(collections.id, collectionId))
      .get();
    if (!colRow) {
      throw new CommandExecutionError("COLLECTION_NOT_FOUND", "Collection not found.");
    }

    const currentStudyDay = computeStudyDay(now, colRow.timezone, colRow.dayRolloverHour);
    const cardRows = connection.db
      .select()
      .from(cards)
      .where(and(eq(cards.collectionId, collectionId), inArray(cards.id, [...cardIds])))
      .all();

    const byId = new Map(cardRows.map((row) => [row.id, row]));
    for (const cardId of cardIds) {
      const row = byId.get(cardId);
      if (!row || row.trashedAt !== null) {
        throw new CommandExecutionError("ENTITY_NOT_FOUND", `Active Card "${cardId}" not found.`);
      }
    }

    let nextPosition = restoreNewPosition ? 0 : nextNewCardPosition(ctx);
    const createdReviewIds: string[] = [];

    for (let i = 0; i < cardIds.length; i += 1) {
      const cardId = cardIds[i];
      if (!cardId) continue;
      const rawRow = byId.get(cardId);
      if (!rawRow) continue;
      const mapped = mapCardRow(rawRow);
      const reviewId = reviewIds?.[i] ?? randomUUID();

      const existingRev = connection.db
        .select({ id: reviews.id })
        .from(reviews)
        .where(eq(reviews.id, reviewId))
        .get();
      if (existingRev) {
        throw new CommandExecutionError(
          "ENTITY_ALREADY_EXISTS",
          `Review "${reviewId}" already exists.`,
        );
      }

      const nextScheduling = planResetCard({
        scheduling: mapped.scheduling,
        restoreNewPosition,
        resetCounts,
        assignedNewPosition: restoreNewPosition ? undefined : nextPosition,
      });
      if (!restoreNewPosition) {
        nextPosition += 1;
      }

      const stateBefore: ReviewStateBeforeSnapshot = {
        scheduling: mapped.scheduling,
        buriedSiblingIds: [],
        addedLeechTag: false,
      };

      connection.db
        .insert(reviews)
        .values({
          id: reviewId,
          collectionId,
          cardId: mapped.id,
          attemptId: null,
          reviewedAt: now,
          studyDay: currentStudyDay,
          kind: "manual",
          rating: null,
          durationMs: 0,
          cardStateBefore: mapped.scheduling.state,
          scheduledDaysBefore: mapped.scheduling.scheduledDays,
          elapsedDays: null,
          undoneAt: null,
          stateBeforeJson: JSON.stringify(stateBefore),
          nativeTransition: { action: "reset" },
        })
        .run();

      connection.db
        .update(cards)
        .set({
          ...schedulingColumns(nextScheduling),
          updatedAt: now,
        })
        .where(and(eq(cards.collectionId, collectionId), eq(cards.id, mapped.id)))
        .run();

      createdReviewIds.push(reviewId);
    }

    return [...createdReviewIds, ...cardIds];
  },

  "card.bulk_change_home_deck"({ connection, collectionId, now, recordReplicaChanges }, payload) {
    const { cardIds, targetDeckId } = payload;
    const targetDeck = connection.db
      .select({ id: decks.id, trashedAt: decks.trashedAt })
      .from(decks)
      .where(and(eq(decks.collectionId, collectionId), eq(decks.id, targetDeckId)))
      .get();
    if (!targetDeck || targetDeck.trashedAt !== null) {
      throw new CommandExecutionError(
        "ENTITY_NOT_FOUND",
        `Active Home Deck "${targetDeckId}" not found in Collection.`,
      );
    }

    const foundCards = connection.db
      .select({ id: cards.id, trashedAt: cards.trashedAt })
      .from(cards)
      .where(and(eq(cards.collectionId, collectionId), inArray(cards.id, [...cardIds])))
      .all();

    if (foundCards.length !== cardIds.length) {
      throw new CommandExecutionError(
        "ENTITY_NOT_FOUND",
        "One or more selected Cards were not found in this Collection.",
      );
    }
    for (const card of foundCards) {
      if (card.trashedAt !== null) {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          `Cannot change Home Deck for trashed Card "${card.id}".`,
        );
      }
    }

    connection.db
      .update(cards)
      .set({ deckId: targetDeckId, updatedAt: now })
      .where(and(eq(cards.collectionId, collectionId), inArray(cards.id, [...cardIds])))
      .run();
    recordReplicaChanges({ cardIds });

    return [...cardIds];
  },

  "card.bulk_set_state"({ connection, collectionId, now }, payload) {
    const { cardIds, action } = payload;
    const colRow = connection.db
      .select({ timezone: collections.timezone, dayRolloverHour: collections.dayRolloverHour })
      .from(collections)
      .where(eq(collections.id, collectionId))
      .get();
    if (!colRow) {
      throw new CommandExecutionError("COLLECTION_NOT_FOUND", "Collection not found.");
    }

    const currentStudyDay = computeStudyDay(now, colRow.timezone, colRow.dayRolloverHour);
    const foundCards = connection.db
      .select()
      .from(cards)
      .where(and(eq(cards.collectionId, collectionId), inArray(cards.id, [...cardIds])))
      .all();

    if (foundCards.length !== cardIds.length) {
      throw new CommandExecutionError(
        "ENTITY_NOT_FOUND",
        "One or more selected Cards were not found in this Collection.",
      );
    }

    for (const rawCard of foundCards) {
      if (rawCard.trashedAt !== null) {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          `Cannot update state for trashed Card "${rawCard.id}".`,
        );
      }
      const mapped = mapCardRow(rawCard);
      const nextScheduling = applyBulkCardStateTransition(
        action,
        mapped.scheduling,
        currentStudyDay,
      );
      connection.db
        .update(cards)
        .set({
          ...schedulingColumns(nextScheduling),
          updatedAt: now,
        })
        .where(and(eq(cards.collectionId, collectionId), eq(cards.id, mapped.id)))
        .run();
    }

    return [...cardIds];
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
      expectedFilteredDeckId,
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

    if (card.suspended) {
      throw new CommandExecutionError("INVARIANT_VIOLATION", "Cannot rate a suspended Card.");
    }

    if (card.buriedUntilDay !== null && card.buriedUntilDay >= studyDay) {
      throw new CommandExecutionError("INVARIANT_VIOLATION", "Cannot rate a buried Card.");
    }

    if (expectedFilteredDeckId !== undefined && expectedFilteredDeckId !== card.filteredDeckId) {
      throw new CommandExecutionError(
        "INVARIANT_VIOLATION",
        expectedFilteredDeckId !== null
          ? "Card is not currently in this Filtered Deck."
          : "Cannot rate a Card currently in a Filtered Deck outside that Filtered Deck.",
      );
    }

    if (kind === "cram" && card.filteredDeckId === null) {
      throw new CommandExecutionError(
        "INVARIANT_VIOLATION",
        "Cannot record a cram Review on a Card outside a Filtered Deck.",
      );
    }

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

    if (reviewRow.stateBeforeJson === null) {
      throw new CommandExecutionError(
        "INVARIANT_VIOLATION",
        `Review "${reviewId}" cannot be undone because it has no undo snapshot.`,
      );
    }
    let snapshot: ReviewStateBeforeSnapshot;
    try {
      snapshot = JSON.parse(reviewRow.stateBeforeJson) as ReviewStateBeforeSnapshot;
      if (!snapshot?.scheduling) throw new Error("Missing Scheduling State");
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
