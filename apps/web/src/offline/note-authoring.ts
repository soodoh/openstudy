import {
  activeCardDeckOverride,
  findFallbackActiveDeckId,
  imageOcclusionNoteFieldError,
  planNoteCards,
  planNoteTypeConversion,
  sanitizeNoteFields,
  validateNoteTypeConversionMapping,
} from "@openstudy/card-runtime";
import {
  type AuthoredCardTransition,
  activeDeckSet,
  type Card,
  type CollectionSnapshot,
  computeSortFieldNormalized,
  createInitialSchedulingState,
  isOfflineAuthorableNoteType,
  type Note,
  type NoteType,
  normalizeTagList,
  type OfflineNoteAuthoring,
  type OrphanConfirmationImpact,
} from "@openstudy/domain";
import type { BrowserChangeNoteTypeSubmitPayload } from "@openstudy/ui";
import { createOperationId } from "../lib/operation-id";

export interface OfflineAuthorInput {
  readonly noteId?: string;
  readonly noteTypeId: string;
  readonly deckId: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly tags: readonly string[];
  readonly confirmOrphanCards: boolean;
}

export function prepareOfflineNoteAuthoring(
  snapshot: CollectionSnapshot,
  input: OfflineAuthorInput,
) {
  const type = snapshot.noteTypes.find(({ id }) => id === input.noteTypeId);
  const decks = activeDeckSet(snapshot.decks);
  if (!type || !isOfflineAuthorableNoteType(type.kind) || !decks.activeIds.has(input.deckId))
    return null;
  const noteId = input.noteId ?? createOperationId();
  if (!noteId) return null;
  if (
    input.noteId &&
    !snapshot.notes.some(
      (note) => note.id === noteId && note.trashedAt === null && note.noteTypeId === type.id,
    )
  )
    return null;
  const fields = sanitizeNoteFields(type, input.fields);
  const fieldError = imageOcclusionNoteFieldError(type, fields);
  if (fieldError) return { status: "invalid", message: fieldError } as const;
  const before = snapshot.cards.filter((card) => card.noteId === noteId);
  const plan = planNoteCards({
    noteId,
    noteType: type,
    fields,
    existingCards: before,
    noteActive: true,
    decks,
    preferredDeckId: input.deckId,
  });
  if (!input.noteId && !plan.specs.length) return null;
  if (plan.orphanConfirmation && !input.confirmOrphanCards) {
    return { status: "orphan_confirmation_required", impact: plan.orphanConfirmation } as const;
  }
  const cards = plan.create.map(({ spec, deckId }) => ({
    id: createOperationId(),
    generationKey: spec.generationKey,
    deckId: deckId ?? input.deckId,
  }));
  const payload = {
    id: noteId,
    noteTypeId: type.id,
    noteTypeUpdatedAt: type.updatedAt,
    noteTypeName: type.name,
    fields,
    tags: normalizeTagList(input.tags),
    cards,
    transitions: plan.transitions,
    dependsOn: [],
    intent: { kind: input.noteId ? "update" : "create", deckId: input.deckId },
  } satisfies Omit<OfflineNoteAuthoring, "cards"> & {
    readonly cards: readonly { readonly id: string | undefined }[];
  };
  return {
    status: "planned",
    payload,
    cardCount:
      before.filter((card) => card.trashedAt === null).length -
      plan.orphan.length +
      cards.length +
      plan.restore.length,
  } as const;
}

type OfflineConversion = Omit<BrowserChangeNoteTypeSubmitPayload, "confirmOrphanCards"> & {
  readonly noteId: string;
};
export type OfflineConversionInput = OfflineConversion & { readonly confirmOrphanCards: boolean };

export function previewOfflineNoteConversion(
  snapshot: CollectionSnapshot,
  input: OfflineConversion,
) {
  const note = snapshot.notes.find(
    ({ id, trashedAt }) => id === input.noteId && trashedAt === null,
  );
  const source = snapshot.noteTypes.find(({ id }) => id === note?.noteTypeId);
  const target = snapshot.noteTypes.find(({ id }) => id === input.targetNoteTypeId);
  if (
    !note ||
    !source ||
    !target ||
    source.id === target.id ||
    !isOfflineAuthorableNoteType(source.kind) ||
    !isOfflineAuthorableNoteType(target.kind)
  ) {
    return { ok: false, message: "This Note Type conversion is not available offline." } as const;
  }
  const error = validateNoteTypeConversionMapping(source, target, input);
  if (error) return { ok: false, message: error } as const;
  const before = snapshot.cards.filter(({ noteId }) => noteId === note.id);
  const plan = planNoteTypeConversion(source, target, note.id, note.fields, before, input);
  if (!plan.ok) return plan;
  return { ok: true, note, source, target, before, plan } as const;
}

export function prepareOfflineNoteConversion(
  snapshot: CollectionSnapshot,
  input: OfflineConversionInput,
) {
  const preview = previewOfflineNoteConversion(snapshot, input);
  if (!preview.ok) return { status: "invalid", message: preview.message } as const;
  const { note, source, target, before, plan } = preview;
  if (plan.orphanedCards.length && !input.confirmOrphanCards) {
    const impact: OrphanConfirmationImpact = {
      kind: "orphan_cards_confirmation_required",
      affectedCount: plan.orphanedCards.length,
      affectedCards: plan.orphanedCards.map(({ impact }) => impact),
    };
    return { status: "orphan_confirmation_required", impact } as const;
  }
  const { activeIds, defaultDeckId } = activeDeckSet(snapshot.decks);
  const cards = plan.newCards.map((spec) => ({
    id: createOperationId(),
    generationKey: spec.generationKey,
    deckId:
      activeCardDeckOverride(spec, activeIds) ??
      findFallbackActiveDeckId(undefined, spec.siblingDeckIds, activeIds, defaultDeckId),
  }));
  const byId = new Map(before.map((card) => [card.id, card]));
  const transitions: AuthoredCardTransition[] = [];
  for (const { cardId, previousGenerationKey, nextGenerationKey } of plan.cardMigrations) {
    const card = byId.get(cardId);
    if (card && previousGenerationKey !== nextGenerationKey)
      transitions.push({
        id: cardId,
        generationKey: nextGenerationKey,
        deckId: card.deckId,
        trashed: false,
        trashReason: null,
      });
  }
  for (const { cardId, nextGenerationKey } of plan.trashedCollisions) {
    const card = byId.get(cardId);
    if (card)
      transitions.push({
        id: cardId,
        generationKey: nextGenerationKey,
        deckId: card.deckId,
        trashed: true,
        trashReason: card.trashReason,
      });
  }
  for (const {
    impact: { cardId, deckId },
    nextGenerationKey,
  } of plan.orphanedCards) {
    transitions.push({
      id: cardId,
      generationKey: nextGenerationKey,
      deckId,
      trashed: true,
      trashReason: "orphan",
    });
  }
  const payload = {
    id: note.id,
    noteTypeId: target.id,
    noteTypeUpdatedAt: target.updatedAt,
    noteTypeName: target.name,
    fields: plan.fields,
    tags: note.tags,
    cards,
    transitions,
    dependsOn: [],
    intent: {
      kind: "convert",
      sourceNoteTypeId: source.id,
      fieldMapping: input.fieldMapping,
      templateMapping: input.templateMapping,
    },
  } satisfies Omit<OfflineNoteAuthoring, "cards"> & {
    readonly cards: readonly { id: string | undefined; deckId: string | null }[];
  };
  return {
    status: "planned",
    payload,
    cardCount: plan.cardMigrations.length + cards.length,
  } as const;
}

/**
 * Replays a saved Note authoring change on the local rows. It applies the recorded payload and
 * does not re-plan: the Instance re-plans and verifies. Returns false when the change cannot
 * apply to the current rows, so the overlay skips it; an already-applied create or conversion
 * (the canonical delta can arrive before the receipt) is a no-op.
 */
export function projectNoteAuthoring(
  rows: { readonly notes: Map<string, Note>; readonly cards: Map<string, Card> },
  payload: OfflineNoteAuthoring,
  ctx: {
    readonly types: ReadonlyMap<string, NoteType>;
    readonly collectionId: string;
    readonly now: number;
    readonly nextPosition: () => number;
  },
): boolean {
  const { notes, cards } = rows;
  const {
    id,
    fields,
    tags,
    noteTypeId,
    noteTypeUpdatedAt,
    cards: created,
    transitions,
    intent,
  } = payload;
  const { now, collectionId } = ctx;
  const note = notes.get(id);
  const type = ctx.types.get(noteTypeId);
  const sourceId = intent.kind === "convert" ? intent.sourceNoteTypeId : noteTypeId;
  // The canonical delta can arrive before the receipt. Don't create another copy.
  if (
    note?.noteTypeId === noteTypeId &&
    note.trashedAt === null &&
    intent.kind !== "update" &&
    (intent.kind === "create" || sourceId !== note.noteTypeId) &&
    created.every((card) => cards.get(card.id)?.noteId === id)
  )
    return true;
  if (
    !type ||
    type.updatedAt !== noteTypeUpdatedAt ||
    (intent.kind === "create"
      ? note
      : !note || note.trashedAt !== null || note.noteTypeId !== sourceId) ||
    transitions.some((card) => cards.get(card.id)?.noteId !== id) ||
    created.some((card) => cards.has(card.id) && cards.get(card.id)?.noteId !== id)
  )
    return false;
  notes.set(id, {
    id,
    collectionId,
    fields,
    tags: intent.kind === "convert" && note ? note.tags : tags,
    noteTypeId,
    sortFieldNormalized: computeSortFieldNormalized(type.fields, fields),
    trashedAt: null,
    createdAt: note?.createdAt ?? now,
    updatedAt: now,
  });
  for (const transition of transitions) {
    const card = cards.get(transition.id);
    if (!card || card.noteId !== id) continue;
    const { trashed, ...shape } = transition;
    cards.set(card.id, {
      ...card,
      ...shape,
      trashedAt: trashed ? (card.trashedAt ?? now) : null,
      updatedAt: now,
    });
  }
  for (const card of created) {
    if (cards.has(card.id)) continue;
    cards.set(card.id, {
      ...card,
      collectionId,
      noteId: id,
      scheduling: createInitialSchedulingState(ctx.nextPosition()),
      trashedAt: null,
      trashReason: null,
      createdAt: now,
      updatedAt: now,
    });
  }
  return true;
}
