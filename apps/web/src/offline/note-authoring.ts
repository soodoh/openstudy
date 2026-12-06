import {
  activeCardDeckOverride,
  describeOrphanedCards,
  findFallbackActiveDeckId,
  imageOcclusionNoteFieldError,
  listCardsSync,
  orphanedConversionKey,
  planNoteTypeConversion,
  reconcileNoteCards,
  sanitizeNoteFields,
  trashedConversionKey,
  validateNoteTypeConversionMapping,
} from "@openstudy/card-runtime";
import {
  type AuthoredCardTransition,
  type CollectionSnapshot,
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
  const activeIds = new Set(
    snapshot.decks.filter((deck) => deck.trashedAt === null).map(({ id }) => id),
  );
  if (!type || type.kind === "programmable" || !activeIds.has(input.deckId)) return null;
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
  const specs = listCardsSync(type, { fields });
  if (!input.noteId && !specs.length) return null;
  const before = snapshot.cards.filter((card) => card.noteId === noteId);
  const plan = reconcileNoteCards(specs, before);
  if (plan.orphan.length && !input.confirmOrphanCards) {
    const impact: OrphanConfirmationImpact = {
      kind: "orphan_cards_confirmation_required",
      affectedCount: plan.orphan.length,
      affectedCards: describeOrphanedCards(noteId, type, plan.orphan),
    };
    return { status: "orphan_confirmation_required", impact } as const;
  }
  const cards = plan.create.map((spec) => ({
    id: createOperationId(),
    generationKey: spec.generationKey,
    deckId: activeCardDeckOverride(spec, activeIds) ?? input.deckId,
  }));
  const transitions: AuthoredCardTransition[] = [
    ...plan.orphan.map(({ id, generationKey, deckId }) => ({
      id,
      generationKey,
      deckId,
      trashed: true,
      trashReason: "orphan" as const,
    })),
    ...plan.restore.map(({ id, generationKey, deckId }) => ({
      id,
      generationKey,
      deckId: activeIds.has(deckId) ? deckId : input.deckId,
      trashed: false,
      trashReason: null,
    })),
  ];
  const payload = {
    id: noteId,
    noteTypeId: type.id,
    noteTypeUpdatedAt: type.updatedAt,
    noteTypeName: type.name,
    fields,
    tags: normalizeTagList(input.tags),
    cards,
    transitions,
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
    source.kind === "programmable" ||
    target.kind === "programmable"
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
      affectedCards: plan.orphanedCards,
    };
    return { status: "orphan_confirmation_required", impact } as const;
  }
  const activeDecks = snapshot.decks.filter((deck) => deck.trashedAt === null);
  const activeIds = new Set(activeDecks.map(({ id }) => id));
  const defaultDeckId =
    activeDecks.find(({ isDefault }) => isDefault)?.id ?? [...activeIds].sort()[0] ?? null;
  const cards = plan.newCards.map((spec) => ({
    id: createOperationId(),
    generationKey: spec.generationKey,
    deckId:
      activeCardDeckOverride(spec, activeIds) ??
      findFallbackActiveDeckId(undefined, spec.siblingDeckIds, activeIds, defaultDeckId),
  }));
  const claimed = new Set([
    ...plan.newCards.map(({ generationKey }) => generationKey),
    ...plan.cardMigrations.map(({ nextGenerationKey }) => nextGenerationKey),
  ]);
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
  for (const { cardId, previousGenerationKey } of plan.trashedCollisions) {
    const card = byId.get(cardId);
    if (card)
      transitions.push({
        id: cardId,
        generationKey: trashedConversionKey(previousGenerationKey, cardId),
        deckId: card.deckId,
        trashed: true,
        trashReason: card.trashReason,
      });
  }
  for (const { cardId, generationKey, deckId } of plan.orphanedCards) {
    transitions.push({
      id: cardId,
      generationKey: orphanedConversionKey(generationKey, cardId, claimed),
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
