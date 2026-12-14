import { randomUUID } from "node:crypto";
import { planNoteCards, resolveCardTemplateName } from "@openstudy/card-runtime";
import {
  type ActiveDeckSet,
  type CreateCardInput,
  createInitialSchedulingState,
  type NoteType,
  type NoteTypeKind,
  type OrphanConfirmationImpact,
  type OrphanedCardImpactEntry,
} from "@openstudy/domain";
import { and, eq, inArray } from "drizzle-orm";
import {
  type CommandExecutionContext,
  CommandExecutionError,
  loadActiveDeckSet,
  nextNewCardPosition,
  requireActiveHomeDeck,
  requireUnusedCardIds,
  schedulingColumns,
} from "./commands/shared";
import { cards } from "./schema";

const RECONCILABLE_NOTE_TYPE_KIND: Readonly<Record<NoteTypeKind, boolean>> = {
  standard: true,
  cloze: true,
  image_occlusion: true,
  programmable: false,
};

export interface NoteCardReconciliationTarget {
  readonly noteId: string;
  readonly noteType: NoteType;
  /** Already sanitized by the caller. */
  readonly fields: Readonly<Record<string, string>>;
  /** Cards are restored or created only while the Note is active. */
  readonly noteActive: boolean;
  /** Optional preferred Home Deck (e.g. `note.update`'s `defaultDeckId`). */
  readonly preferredDeckId?: string;
  /** Optional Note Type used to name Orphaned Cards so removed Card Templates keep their previous names (`note_type.update`). */
  readonly orphanLabelNoteType?: NoteType;
  /** Optional caller-supplied Card overrides (ID, Home Deck, Scheduling State) for newly created Cards (`note.update` / offline / import). */
  readonly createCards?: readonly CreateCardInput[];
  /** When true, skip orphan and restore transitions (import adding missing Sibling Cards only). */
  readonly createOnly?: boolean;
  /** When true, only create planned Cards whose `generationKey` is present in `createCards` (`ctx.importNoteCardsOnly`). */
  readonly restrictCreateToOverrides?: boolean;
}

export interface PlannedCardCreation {
  readonly noteId: string;
  readonly generationKey: string;
  readonly deckId: string | null;
  readonly override?: CreateCardInput;
}

export interface CardReconciliationPlan {
  /** Loaded once when at least one target is reconcilable; `null` when no targets are reconcilable. */
  readonly activeDecks: ActiveDeckSet | null;
  readonly orphans: readonly OrphanedCardImpactEntry[];
  readonly restores: readonly { readonly cardId: string; readonly deckId: string | null }[];
  readonly creates: readonly PlannedCardCreation[];
  /** Non-null exactly when `orphans` is non-empty. */
  readonly orphanConfirmation: OrphanConfirmationImpact | null;
}

export interface ApplyCardReconciliationOptions {
  readonly confirmOrphanCards?: boolean;
  /** Subject phrase for the confirmation message, e.g. "Saving this Note", "Saving this Note Type", "Applying Find & Replace". */
  readonly actionLabel: string;
  /** Runs after the ADR-0005 orphan confirmation gate passes and before any Card rows are written. */
  readonly writeParents?: () => void;
}

/**
 * Plans SQLite Card reconciliation across one or more Notes against `@openstudy/card-runtime`'s
 * `planNoteCards` using a single batched `cards` read and one `activeDecks` load.
 */
export function planCollectionNoteCards(
  dbCtx: Pick<CommandExecutionContext, "connection" | "collectionId">,
  targets: readonly NoteCardReconciliationTarget[],
): CardReconciliationPlan {
  const reconcilableTargets = targets.filter(
    (target) => RECONCILABLE_NOTE_TYPE_KIND[target.noteType.kind],
  );
  if (reconcilableTargets.length === 0) {
    return {
      activeDecks: null,
      orphans: [],
      restores: [],
      creates: [],
      orphanConfirmation: null,
    };
  }

  const { connection, collectionId } = dbCtx;
  const activeDecks = loadActiveDeckSet(dbCtx);
  const noteIds = [...new Set(reconcilableTargets.map((target) => target.noteId))];
  const existingCardRows = connection.db
    .select({
      id: cards.id,
      noteId: cards.noteId,
      generationKey: cards.generationKey,
      deckId: cards.deckId,
      trashedAt: cards.trashedAt,
      trashReason: cards.trashReason,
    })
    .from(cards)
    .where(and(eq(cards.collectionId, collectionId), inArray(cards.noteId, noteIds)))
    .all();

  const cardsByNoteId = new Map<string, typeof existingCardRows>();
  for (const row of existingCardRows) {
    const list = cardsByNoteId.get(row.noteId);
    if (list) {
      list.push(row);
    } else {
      cardsByNoteId.set(row.noteId, [row]);
    }
  }

  const orphans: OrphanedCardImpactEntry[] = [];
  const restores: Array<{ readonly cardId: string; readonly deckId: string | null }> = [];
  const creates: PlannedCardCreation[] = [];

  for (const target of reconcilableTargets) {
    const plan = planNoteCards({
      noteId: target.noteId,
      noteType: target.noteType,
      fields: target.fields,
      existingCards: cardsByNoteId.get(target.noteId) ?? [],
      noteActive: target.noteActive,
      decks: activeDecks,
      preferredDeckId: target.preferredDeckId,
    });

    if (!target.createOnly) {
      if (target.orphanLabelNoteType) {
        for (const card of plan.orphan) {
          orphans.push({
            cardId: card.id,
            noteId: target.noteId,
            generationKey: card.generationKey,
            templateName: resolveCardTemplateName(target.orphanLabelNoteType, card.generationKey),
            deckId: card.deckId,
          });
        }
      } else if (plan.orphanConfirmation) {
        orphans.push(...plan.orphanConfirmation.affectedCards);
      }

      for (const { card, deckId } of plan.restore) {
        restores.push({ cardId: card.id, deckId });
      }
    }

    const overrideByKey = new Map<string, CreateCardInput>();
    for (const item of target.createCards ?? []) {
      overrideByKey.set(item.generationKey, item);
    }

    for (const { spec, deckId } of plan.create) {
      const override = overrideByKey.get(spec.generationKey);
      if (target.restrictCreateToOverrides && !override) {
        continue;
      }
      creates.push({
        noteId: target.noteId,
        generationKey: spec.generationKey,
        deckId,
        ...(override ? { override } : {}),
      });
    }
  }

  const orphanConfirmation: OrphanConfirmationImpact | null =
    orphans.length > 0
      ? {
          kind: "orphan_cards_confirmation_required",
          affectedCount: orphans.length,
          affectedCards: orphans,
        }
      : null;

  return {
    activeDecks,
    orphans,
    restores,
    creates,
    orphanConfirmation,
  };
}

/**
 * Enforces the ADR-0005 Orphaned Card confirmation gate, invokes `writeParents` once confirmed,
 * and applies orphan trashing, orphan reactivation, and new Card insertion in order.
 * Returns touched Card IDs in `[...orphanIds, ...restoredIds, ...createdIds]` order.
 */
export function applyCardReconciliation(
  ctx: CommandExecutionContext,
  plan: CardReconciliationPlan,
  options: ApplyCardReconciliationOptions,
): string[] {
  if (plan.orphanConfirmation && options.confirmOrphanCards !== true) {
    const count = plan.orphanConfirmation.affectedCount;
    throw new CommandExecutionError(
      "ORPHAN_CONFIRMATION_REQUIRED",
      `${options.actionLabel} will move ${count} Orphaned ${count === 1 ? "Card" : "Cards"} to Trash. Confirm to proceed.`,
      plan.orphanConfirmation,
    );
  }

  options.writeParents?.();

  const { connection, collectionId, now } = ctx;
  const touchedCardIds: string[] = [];

  if (plan.orphans.length > 0) {
    const orphanIds = plan.orphans.map((entry) => entry.cardId);
    connection.db
      .update(cards)
      .set({ trashedAt: now, trashReason: "orphan", updatedAt: now })
      .where(and(eq(cards.collectionId, collectionId), inArray(cards.id, orphanIds)))
      .run();
    touchedCardIds.push(...orphanIds);
  }

  for (const restore of plan.restores) {
    connection.db
      .update(cards)
      .set({
        trashedAt: null,
        trashReason: null,
        deckId: requireActiveHomeDeck(restore.deckId),
        updatedAt: now,
      })
      .where(and(eq(cards.collectionId, collectionId), eq(cards.id, restore.cardId)))
      .run();
    touchedCardIds.push(restore.cardId);
  }

  if (plan.creates.length > 0) {
    requireUnusedCardIds(
      connection,
      plan.creates.flatMap(({ override }) => (override ? [override.id] : [])),
    );
    let nextPosition = nextNewCardPosition(ctx);
    for (const creation of plan.creates) {
      let resolvedDeckId: string;
      if (creation.override) {
        if (!plan.activeDecks?.activeIds.has(creation.override.deckId)) {
          throw new CommandExecutionError(
            "ENTITY_NOT_FOUND",
            `Active Home Deck "${creation.override.deckId}" not found in Collection.`,
          );
        }
        resolvedDeckId = creation.override.deckId;
      } else {
        resolvedDeckId = requireActiveHomeDeck(creation.deckId);
      }

      const newCardId = creation.override?.id ?? randomUUID();
      const scheduling =
        creation.override?.scheduling ?? createInitialSchedulingState(nextPosition);
      if (!creation.override?.scheduling) {
        nextPosition += 1;
      }

      connection.db
        .insert(cards)
        .values({
          id: newCardId,
          collectionId,
          noteId: creation.noteId,
          generationKey: creation.generationKey,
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

  return touchedCardIds;
}
