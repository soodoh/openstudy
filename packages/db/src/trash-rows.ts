import {
  planTrashChange,
  type TrashChange,
  type TrashFootprint,
  type TrashPatch,
  type TrashPlan,
  type TrashRowSource,
} from "@openstudy/domain";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { OpenStudyDatabase } from "./client";
import { type CommandExecutionContext, CommandExecutionError } from "./commands/shared";
import { cards, decks, notes } from "./schema";

const cardColumns = {
  id: cards.id,
  noteId: cards.noteId,
  deckId: cards.deckId,
  trashedAt: cards.trashedAt,
  trashReason: cards.trashReason,
};

/**
 * SQLite adapter for the Trash planner's read port, inside the command transaction. Decks come
 * back in row order (read once); Notes and Cards by `(createdAt, id)`.
 */
export function sqliteTrashRows({
  connection,
  collectionId,
}: {
  readonly connection: OpenStudyDatabase;
  readonly collectionId: string;
}): TrashRowSource {
  let deckRows: ReturnType<TrashRowSource["decks"]> | undefined;
  const cardsWhere =
    (column: typeof cards.id | typeof cards.noteId | typeof cards.deckId) =>
    (ids: readonly string[]) =>
      ids.length === 0
        ? []
        : connection.db
            .select(cardColumns)
            .from(cards)
            .where(and(eq(cards.collectionId, collectionId), inArray(column, [...ids])))
            .orderBy(asc(cards.createdAt), asc(cards.id))
            .all();
  return {
    decks() {
      deckRows ??= connection.db
        .select({
          id: decks.id,
          parentDeckId: decks.parentDeckId,
          trashedAt: decks.trashedAt,
          isDefault: decks.isDefault,
        })
        .from(decks)
        .where(eq(decks.collectionId, collectionId))
        .all();
      return deckRows;
    },
    notes: (ids) =>
      ids.length === 0
        ? []
        : connection.db
            .select({ id: notes.id, trashedAt: notes.trashedAt })
            .from(notes)
            .where(and(eq(notes.collectionId, collectionId), inArray(notes.id, [...ids])))
            .orderBy(asc(notes.createdAt), asc(notes.id))
            .all(),
    cards: cardsWhere(cards.id),
    cardsOfNotes: cardsWhere(cards.noteId),
    cardsInDecks: cardsWhere(cards.deckId),
  };
}

/** The patch, or the refusal thrown as the online command's error. */
export function requirePlan(plan: TrashPlan): TrashPatch {
  if (!plan.ok) throw new CommandExecutionError(plan.refusal.code, plan.refusal.message);
  return plan.patch;
}

/** Groups rows with identical column values so each group is one `update ... where id in`. */
function groupWrites<T extends { readonly id: string }>(rows: readonly T[]) {
  const groups = new Map<string, { readonly values: Omit<T, "id">; readonly ids: string[] }>();
  for (const { id, ...values } of rows) {
    const key = JSON.stringify(values);
    const group = groups.get(key);
    if (group) group.ids.push(id);
    else groups.set(key, { values, ids: [id] });
  }
  return [...groups.values()];
}

/**
 * Writes a planned Trash patch in the command transaction and records exactly its rows for
 * replica pulls.
 */
export function applyTrashPatch(ctx: CommandExecutionContext, patch: TrashPatch): void {
  const { connection, collectionId, now } = ctx;
  if (patch.at !== now) throw new Error("A Trash patch must be planned at the command's time.");
  for (const { values, ids } of groupWrites(patch.decks)) {
    connection.db
      .update(decks)
      .set({ ...values, updatedAt: now })
      .where(and(eq(decks.collectionId, collectionId), inArray(decks.id, ids)))
      .run();
  }
  for (const { values, ids } of groupWrites(patch.notes)) {
    connection.db
      .update(notes)
      .set({ ...values, updatedAt: now })
      .where(and(eq(notes.collectionId, collectionId), inArray(notes.id, ids)))
      .run();
  }
  for (const { values, ids } of groupWrites(patch.cards)) {
    connection.db
      .update(cards)
      .set({ ...values, updatedAt: now })
      .where(and(eq(cards.collectionId, collectionId), inArray(cards.id, ids)))
      .run();
  }
  ctx.recordReplicaChanges({
    deckIds: patch.decks.map(({ id }) => id),
    noteIds: patch.notes.map(({ id }) => id),
    cardIds: patch.cards.map(({ id }) => id),
  });
}

/** Plans one Trash change against the Collection's rows, then writes it: an online Trash command. */
export function runTrashChange(ctx: CommandExecutionContext, change: TrashChange): TrashPatch {
  const patch = requirePlan(planTrashChange(sqliteTrashRows(ctx), change, ctx.now));
  applyTrashPatch(ctx, patch);
  return patch;
}

/**
 * Plans each change on its own, exactly as `runTrashChange` would, then writes the merged patches
 * and records their rows once. Every change is planned before any row is written.
 */
export function runTrashChanges(
  ctx: CommandExecutionContext,
  changes: readonly TrashChange[],
): TrashPatch {
  const rows = sqliteTrashRows(ctx);
  const patches = changes.map((change) => requirePlan(planTrashChange(rows, change, ctx.now)));
  const union = (pick: (footprint: TrashFootprint) => readonly string[]) => [
    ...new Set(patches.flatMap((patch) => pick(patch.footprint))),
  ];
  const merged: TrashPatch = {
    at: ctx.now,
    decks: patches.flatMap((patch) => patch.decks),
    notes: patches.flatMap((patch) => patch.notes),
    cards: patches.flatMap((patch) => patch.cards),
    footprint: {
      deckIds: union(({ deckIds }) => deckIds),
      noteIds: union(({ noteIds }) => noteIds),
      cardIds: union(({ cardIds }) => cardIds),
    },
  };
  applyTrashPatch(ctx, merged);
  return merged;
}
