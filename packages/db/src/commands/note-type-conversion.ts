import { randomUUID } from "node:crypto";
import {
  activeCardDeckOverride,
  orphanedConversionKey,
  trashedConversionKey,
} from "@openstudy/card-runtime";
import { createInitialSchedulingState } from "@openstudy/domain";
import { and, eq } from "drizzle-orm";
import type { BulkChangeNoteTypePlan } from "../bulk-previews";
import { cards, notes } from "../schema";
import {
  type CommandExecutionContext,
  CommandExecutionError,
  loadActiveDeckSet,
  nextNewCardPosition,
  resolveFallbackActiveDeckId,
  schedulingColumns,
} from "./shared";

export function applyPlannedNoteTypeConversion(
  ctx: CommandExecutionContext,
  plan: BulkChangeNoteTypePlan,
  confirmOrphanCards: boolean | undefined,
  createCardId: (key: string) => string = () => randomUUID(),
): string[] {
  const { connection, collectionId, now } = ctx;
  const targetNoteTypeId = plan.targetNoteType.id;
  if (plan.orphanedCards.length > 0 && confirmOrphanCards !== true) {
    throw new CommandExecutionError(
      "ORPHAN_CONFIRMATION_REQUIRED",
      `Changing Note Type will move ${plan.orphanedCards.length} Orphaned ${plan.orphanedCards.length === 1 ? "Card" : "Cards"} to Trash. Confirm to proceed.`,
      {
        kind: "orphan_cards_confirmation_required",
        affectedCards: plan.orphanedCards,
        affectedCount: plan.orphanedCards.length,
      },
    );
  }

  const touchedCardIds: string[] = [];

  // 1. Update Note Type & remapped sanitized fields on all Notes
  for (const update of plan.noteUpdates) {
    connection.db
      .update(notes)
      .set({
        noteTypeId: targetNoteTypeId,
        fieldsJson: update.fieldsJson,
        sortFieldNormalized: update.sortFieldNormalized,
        updatedAt: now,
      })
      .where(and(eq(notes.collectionId, collectionId), eq(notes.id, update.noteId)))
      .run();
  }

  // 2. Disambiguate any already-trashed Cards whose generationKey collides with target keys
  for (const collision of plan.trashedCollisions) {
    connection.db
      .update(cards)
      .set({
        generationKey: trashedConversionKey(collision.previousGenerationKey, collision.cardId),
        updatedAt: now,
      })
      .where(and(eq(cards.collectionId, collectionId), eq(cards.id, collision.cardId)))
      .run();
    touchedCardIds.push(collision.cardId);
  }

  // 3. Move confirmed Orphaned Cards to Trash (and disambiguate if their old key collides with a migrated/new key)
  if (plan.orphanedCards.length > 0) {
    const claimedKeysByNote = new Map<string, Set<string>>();
    for (const m of plan.cardMigrations) {
      const set = claimedKeysByNote.get(m.noteId) ?? new Set<string>();
      set.add(m.nextGenerationKey);
      claimedKeysByNote.set(m.noteId, set);
    }
    for (const c of plan.newCards) {
      const set = claimedKeysByNote.get(c.noteId) ?? new Set<string>();
      set.add(c.generationKey);
      claimedKeysByNote.set(c.noteId, set);
    }

    for (const orphan of plan.orphanedCards) {
      const claimed = claimedKeysByNote.get(orphan.noteId) ?? new Set<string>();
      connection.db
        .update(cards)
        .set({
          generationKey: orphanedConversionKey(orphan.generationKey, orphan.cardId, claimed),
          trashedAt: now,
          trashReason: "orphan",
          updatedAt: now,
        })
        .where(and(eq(cards.collectionId, collectionId), eq(cards.id, orphan.cardId)))
        .run();
      touchedCardIds.push(orphan.cardId);
    }
  }

  // 4. Two-phase re-key for migrated active Cards so swaps never trip UNIQUE(noteId, generationKey)
  const rekeyedMigrations = plan.cardMigrations.filter(
    (m) => m.previousGenerationKey !== m.nextGenerationKey,
  );
  for (const migration of rekeyedMigrations) {
    connection.db
      .update(cards)
      .set({
        generationKey: `__migrate__:${migration.cardId}`,
        updatedAt: now,
      })
      .where(and(eq(cards.collectionId, collectionId), eq(cards.id, migration.cardId)))
      .run();
  }
  for (const migration of rekeyedMigrations) {
    connection.db
      .update(cards)
      .set({
        generationKey: migration.nextGenerationKey,
        updatedAt: now,
      })
      .where(and(eq(cards.collectionId, collectionId), eq(cards.id, migration.cardId)))
      .run();
    touchedCardIds.push(migration.cardId);
  }

  // 5. Create newly generated Cards for unmapped target templates/ordinals
  if (plan.newCards.length > 0) {
    const { activeIds: activeDeckIds, defaultDeckId: collectionDefaultDeckId } =
      loadActiveDeckSet(ctx);
    let nextPosition = nextNewCardPosition(ctx);
    for (const item of plan.newCards) {
      const resolvedDeckId =
        activeCardDeckOverride(item, activeDeckIds) ??
        resolveFallbackActiveDeckId(
          undefined,
          item.siblingDeckIds,
          activeDeckIds,
          collectionDefaultDeckId,
        );
      const newCardId = createCardId(item.generationKey);
      const scheduling = createInitialSchedulingState(nextPosition);
      nextPosition += 1;

      connection.db
        .insert(cards)
        .values({
          id: newCardId,
          collectionId,
          noteId: item.noteId,
          generationKey: item.generationKey,
          deckId: resolvedDeckId,
          ...schedulingColumns(scheduling),
          trashedAt: null,
          trashReason: null,
          createdAt: now,
          updatedAt: now,
        })
        .run();
      touchedCardIds.push(newCardId);
    }
  }

  const noteIds = plan.noteUpdates.map(({ noteId }) => noteId);
  ctx.recordReplicaChanges({
    noteIds,
    cardIds: touchedCardIds,
    tagIds: [],
    noteEdits: noteIds.map((id) => ({
      id,
      fields: [],
      tagKeys: [],
      noteTypeChanged: plan.sourceNoteType.id !== plan.targetNoteType.id,
    })),
  });
  return [...noteIds, ...touchedCardIds];
}
