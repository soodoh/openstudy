import type {
  ActiveDeckSet,
  AuthoredCardTransition,
  Card,
  NoteType,
  OrphanConfirmationImpact,
  OrphanedCardImpactEntry,
} from "@openstudy/domain";
import { activeCardDeckOverride, findFallbackActiveDeckId } from "./card-home-deck";
import type {
  PlannedCardMigration,
  PlannedNewCardCreation,
  PlannedOrphanedCard,
  PlannedTrashedCardCollision,
} from "./note-type-conversion";
import { listCardsSync, resolveCardTemplateName } from "./runtime";
import type { CardSpec } from "./types";

type ExistingCard = Pick<Card, "id" | "generationKey" | "deckId" | "trashedAt" | "trashReason">;

/** Reconcile the generation keys the fields produce with the Note's existing Cards. */
function reconcileNoteCards<T extends ExistingCard>(
  specs: readonly CardSpec[],
  existing: readonly T[],
) {
  const expected = new Set(specs.map(({ generationKey }) => generationKey));
  const present = new Set(existing.map(({ generationKey }) => generationKey));
  return {
    orphan: existing.filter((card) => card.trashedAt === null && !expected.has(card.generationKey)),
    restore: existing.filter(
      (card) =>
        card.trashedAt !== null &&
        card.trashReason === "orphan" &&
        expected.has(card.generationKey),
    ),
    create: specs.filter(({ generationKey }) => !present.has(generationKey)),
  };
}

function describeOrphanedCards(
  noteId: string,
  noteType: NoteType,
  orphans: readonly ExistingCard[],
): OrphanedCardImpactEntry[] {
  return orphans.map((card) => ({
    cardId: card.id,
    noteId,
    generationKey: card.generationKey,
    templateName: resolveCardTemplateName(noteType, card.generationKey),
    deckId: card.deckId,
  }));
}

export interface NoteCardPlanInput<T extends ExistingCard> {
  readonly noteId: string;
  readonly noteType: NoteType;
  /** Already sanitized by the caller. */
  readonly fields: Readonly<Record<string, string>>;
  /** The Note's Cards in any state; empty for a new Note. */
  readonly existingCards: readonly T[];
  /** Cards are restored or created only while the Note is active. */
  readonly noteActive: boolean;
  readonly decks: ActiveDeckSet;
  /** The editor's Deck, or `note.update`'s `defaultDeckId`. */
  readonly preferredDeckId?: string;
}

export interface NoteCardPlan<T extends ExistingCard> {
  readonly specs: readonly CardSpec[];
  /** Active Cards whose generation key the fields no longer produce. */
  readonly orphan: readonly T[];
  /** Orphaned Cards whose generation key returned, with their resolved Home Deck. */
  readonly restore: readonly { readonly card: T; readonly deckId: string | null }[];
  /** Generation keys the Note has never had, with their resolved Home Deck. */
  readonly create: readonly { readonly spec: CardSpec; readonly deckId: string | null }[];
  /** The V3 wire shape: orphans, then restores. */
  readonly transitions: readonly AuthoredCardTransition[];
  /** Non-null exactly when `orphan` is non-empty. */
  readonly orphanConfirmation: OrphanConfirmationImpact | null;
}

/**
 * One Note's Card changes for an edit (ADR-0005): which Cards are orphaned, restored, or
 * created, and each one's Home Deck. A restored Card keeps an active Home Deck; otherwise it
 * goes where a new Card from the same template would: the template's active Deck override, else
 * the preferred Deck, else an active Sibling's Deck, else the Collection's fallback Deck.
 * `deckId` is null only when the Collection has no active Deck. Pure: no IDs, no clock.
 */
export function planNoteCards<T extends ExistingCard>(
  input: NoteCardPlanInput<T>,
): NoteCardPlan<T> {
  const { noteId, noteType, fields, existingCards, noteActive, decks, preferredDeckId } = input;
  const specs = listCardsSync(noteType, { fields });
  const reconciled = reconcileNoteCards(specs, existingCards);
  const siblingDeckIds = existingCards
    .filter((card) => card.trashedAt === null)
    .map((card) => card.deckId);
  const fallback = () =>
    findFallbackActiveDeckId(preferredDeckId, siblingDeckIds, decks.activeIds, decks.defaultDeckId);
  const specsByKey = new Map(specs.map((spec) => [spec.generationKey, spec]));
  const restore = noteActive
    ? reconciled.restore.map((card) => {
        const spec = specsByKey.get(card.generationKey);
        return {
          card,
          deckId: decks.activeIds.has(card.deckId)
            ? card.deckId
            : ((spec && activeCardDeckOverride(spec, decks.activeIds)) ?? fallback()),
        };
      })
    : [];
  const create = noteActive
    ? reconciled.create.map((spec) => ({
        spec,
        deckId: activeCardDeckOverride(spec, decks.activeIds) ?? fallback(),
      }))
    : [];
  const { orphan } = reconciled;
  const affectedCards = describeOrphanedCards(noteId, noteType, orphan);
  return {
    specs,
    orphan,
    restore,
    create,
    transitions: [
      ...orphan.map(({ id, generationKey, deckId }) => ({
        id,
        generationKey,
        deckId,
        trashed: true,
        trashReason: "orphan" as const,
      })),
      ...restore.map(({ card, deckId }) => ({
        id: card.id,
        generationKey: card.generationKey,
        // A null Home Deck is unreachable in the browser, which needs an active editor Deck.
        deckId: deckId ?? card.deckId,
        trashed: false,
        trashReason: null,
      })),
    ],
    orphanConfirmation: orphan.length
      ? { kind: "orphan_cards_confirmation_required", affectedCount: orphan.length, affectedCards }
      : null,
  };
}

/** The Card part of a `planNoteTypeConversion` result, for one Note or several. */
export interface ConversionCardPlan {
  readonly cardMigrations: readonly PlannedCardMigration[];
  readonly trashedCollisions: readonly PlannedTrashedCardCollision[];
  readonly orphanedCards: readonly PlannedOrphanedCard[];
  readonly newCards: readonly PlannedNewCardCreation[];
}

export interface ConversionCardChanges {
  /** One entry per planned new Card, in plan order. `deckId` is null only with no active Deck. */
  readonly create: readonly {
    readonly noteId: string;
    readonly generationKey: string;
    readonly deckId: string | null;
  }[];
  /** The V3 wire shape: re-keyed migrations, then trashed collisions, then orphans. */
  readonly transitions: readonly AuthoredCardTransition[];
}

/**
 * Note Type conversion's Card changes: each new Card's Home Deck (an active template Deck
 * override, else an active Sibling's Deck, else the Collection's fallback Deck) and the Card
 * transitions. `before` holds the converted Notes' existing Cards.
 */
export function planConversionCardChanges(
  plan: ConversionCardPlan,
  before: readonly ExistingCard[],
  decks: ActiveDeckSet,
): ConversionCardChanges {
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
  return {
    create: plan.newCards.map((card) => ({
      noteId: card.noteId,
      generationKey: card.generationKey,
      deckId:
        activeCardDeckOverride(card, decks.activeIds) ??
        findFallbackActiveDeckId(
          undefined,
          card.siblingDeckIds,
          decks.activeIds,
          decks.defaultDeckId,
        ),
    })),
    transitions,
  };
}
