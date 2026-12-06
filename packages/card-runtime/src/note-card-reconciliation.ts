import type { Card, NoteType, OrphanedCardImpactEntry } from "@openstudy/domain";
import { resolveCardTemplateName } from "./runtime";
import type { CardSpec } from "./types";

type ExistingCard = Pick<Card, "id" | "generationKey" | "deckId" | "trashedAt" | "trashReason">;

/** Reconcile the same generation keys in the Note Editor and in Collection commands. */
export function reconcileNoteCards<T extends ExistingCard>(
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

export function describeOrphanedCards(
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
