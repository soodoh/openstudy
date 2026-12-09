import type { SchedulingState, StudyActionScope, StudyDay } from "@openstudy/domain";
import {
  buryCard,
  isCardBuried,
  suspendCard,
  unburyCard,
  unsuspendCard,
} from "@openstudy/scheduler";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { computeStudyDay } from "../deck-counts";
import { mapCardRow } from "../row-mappers";
import { cards, collections } from "../schema";
import {
  type CommandExecutionContext,
  CommandExecutionError,
  type CommandHandlerMap,
  schedulingColumns,
} from "./shared";

interface CardState {
  readonly id: string;
  readonly scheduling: SchedulingState;
}

function currentStudyDay({ connection, collectionId, now }: CommandExecutionContext): StudyDay {
  const row = connection.db
    .select({ timezone: collections.timezone, dayRolloverHour: collections.dayRolloverHour })
    .from(collections)
    .where(eq(collections.id, collectionId))
    .get();
  if (!row) throw new CommandExecutionError("COLLECTION_NOT_FOUND", "Collection not found.");
  return computeStudyDay(now, row.timezone, row.dayRolloverHour);
}

/**
 * The studied Card and, for `note` scope, its active Siblings: the studied Card first, then the
 * Siblings by ID. Throws `ENTITY_NOT_FOUND` for a missing or trashed Card.
 */
function loadStudyActionCards(
  { connection, collectionId }: CommandExecutionContext,
  cardId: string,
  scope: StudyActionScope,
): { readonly studied: CardState; readonly cards: readonly CardState[] } {
  const row = connection.db
    .select()
    .from(cards)
    .where(and(eq(cards.collectionId, collectionId), eq(cards.id, cardId)))
    .get();
  if (!row || row.trashedAt !== null) {
    throw new CommandExecutionError("ENTITY_NOT_FOUND", `Active Card "${cardId}" not found.`);
  }
  const studied = mapCardRow(row);
  if (scope === "card") return { studied, cards: [studied] };
  const siblings = connection.db
    .select()
    .from(cards)
    .where(
      and(
        eq(cards.collectionId, collectionId),
        eq(cards.noteId, row.noteId),
        isNull(cards.trashedAt),
      ),
    )
    .orderBy(asc(cards.id))
    .all()
    .map(mapCardRow)
    .filter(({ id }) => id !== studied.id);
  return { studied, cards: [studied, ...siblings] };
}

/** Every named Card of this Collection; throws `ENTITY_NOT_FOUND` naming the first missing one. */
function loadNamedCards(
  { connection, collectionId }: CommandExecutionContext,
  cardIds: readonly string[],
): readonly CardState[] {
  const rows = connection.db
    .select()
    .from(cards)
    .where(and(eq(cards.collectionId, collectionId), inArray(cards.id, [...cardIds])))
    .all();
  const byId = new Map(rows.map((row) => [row.id, mapCardRow(row)]));
  return cardIds.map((id) => {
    const card = byId.get(id);
    if (!card) throw new CommandExecutionError("ENTITY_NOT_FOUND", `Card "${id}" not found.`);
    return card;
  });
}

/** Writes each planned Scheduling State and records the changed Cards; returns their IDs. */
function writeScheduling(
  ctx: CommandExecutionContext,
  updates: readonly CardState[],
): readonly string[] {
  const { connection, collectionId, now } = ctx;
  for (const { id, scheduling } of updates) {
    connection.db
      .update(cards)
      .set({ ...schedulingColumns(scheduling), updatedAt: now })
      .where(and(eq(cards.collectionId, collectionId), eq(cards.id, id)))
      .run();
  }
  const cardIds = updates.map(({ id }) => id);
  ctx.recordReplicaChanges({ cardIds });
  return cardIds;
}

/**
 * The study screen's Bury and Suspend, and their Undo. Each handler loads the Cards and plans
 * their Scheduling State inside the command transaction, so a change committed after the study
 * screen loaded the Card is never overwritten. A payload names only the user's intent.
 */
export const cardActionCommandHandlers: CommandHandlerMap<
  "card.bury" | "card.suspend" | "card.unbury" | "card.unsuspend"
> = {
  "card.bury"(ctx, { cardId, scope }) {
    const { studied, cards: candidates } = loadStudyActionCards(ctx, cardId, scope);
    const studyDay = currentStudyDay(ctx);
    if (studied.scheduling.suspended) {
      throw new CommandExecutionError("INVARIANT_VIOLATION", "Cannot bury a suspended Card.");
    }
    if (isCardBuried(studied.scheduling, studyDay)) {
      throw new CommandExecutionError("INVARIANT_VIOLATION", "Card is already buried.");
    }
    // A suspended Sibling stays unburied (ADR-0006); one already buried keeps its burial.
    const updates = candidates
      .filter(({ scheduling }) => !scheduling.suspended && !isCardBuried(scheduling, studyDay))
      .map(({ id, scheduling }) => ({ id, scheduling: buryCard(scheduling, studyDay, "manual") }));
    return [...writeScheduling(ctx, updates)];
  },

  "card.suspend"(ctx, { cardId, scope }) {
    const { studied, cards: candidates } = loadStudyActionCards(ctx, cardId, scope);
    if (studied.scheduling.suspended) {
      throw new CommandExecutionError("INVARIANT_VIOLATION", "Card is already suspended.");
    }
    const updates = candidates
      .filter(({ scheduling }) => !scheduling.suspended)
      .map(({ id, scheduling }) => ({ id, scheduling: suspendCard(scheduling) }));
    return [...writeScheduling(ctx, updates)];
  },

  "card.unbury"(ctx, { cardIds }) {
    // Only a manual burial is this action's to lift: a Sibling burial belongs to a Review.
    const updates = loadNamedCards(ctx, cardIds)
      .filter(({ scheduling }) => scheduling.buryKind === "manual")
      .map(({ id, scheduling }) => ({ id, scheduling: unburyCard(scheduling) }));
    return [...writeScheduling(ctx, updates)];
  },

  "card.unsuspend"(ctx, { cardIds }) {
    const updates = loadNamedCards(ctx, cardIds)
      .filter(({ scheduling }) => scheduling.suspended)
      .map(({ id, scheduling }) => ({ id, scheduling: unsuspendCard(scheduling) }));
    return [...writeScheduling(ctx, updates)];
  },
};
